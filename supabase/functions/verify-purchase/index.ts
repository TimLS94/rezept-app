// Unlocks are granted here, against a receipt, or not at all.
//
// The app used to call grant_platform_entitlement(), grant_recipe_purchase()
// and grant_creator_entitlement() directly. Those functions check exactly one
// thing — that you are signed in — and then hand out Premium or a paid recipe.
// Anyone who could register could unlock everything by calling an HTTP
// endpoint. This function replaces all three: it asks RevenueCat what the user
// actually bought and only then writes, using the service role.
//
// Secrets: REVENUECAT_SECRET_KEY (and the standard SUPABASE_* set).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Must match ENTITLEMENT_ID in lib/purchases.ts exactly, space included.
//
// The two disagreed: the app asked RevenueCat for "Cook_App Pro" and this
// asked for "premium". A purchase would have gone through, the app would have
// unlocked itself on the client's answer, and this would have found no such
// entitlement and written no row — so every server-side check (get_recipe_full,
// cookable_recipes, save_recipe_to_cookbook) would have gone on refusing
// someone who had just paid. Money taken, nothing granted.
const ENTITLEMENT = 'Cook_App Pro';
const STORE_FEE = 0.15; // App Store Small Business Program

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

type Subscriber = {
  entitlements?: Record<string, { expires_date?: string | null; product_identifier?: string }>;
  subscriptions?: Record<string, { expires_date?: string | null; is_sandbox?: boolean }>;
  non_subscriptions?: Record<string, Array<{ id: string; purchase_date: string; is_sandbox?: boolean }>>;
};

// Sandbox receipts are real receipts. Apple signs them, RevenueCat validates
// them, and nothing in the payload stops us writing a genuine entitlement off
// one — which is exactly what used to happen. With RevenueCat's sandbox access
// set to "Anybody", a sandbox purchase bought Premium for free.
//
// Refused by default, so the safe state is the one that needs no action.
// Testing turns it on explicitly:
//
//   npx supabase secrets set ALLOW_SANDBOX_PURCHASES=true
//
// and launch day is `secrets unset` — a line in the secrets list anyone can
// see, rather than a flag buried in code that nobody remembers to flip.
const ALLOW_SANDBOX = Deno.env.get('ALLOW_SANDBOX_PURCHASES') === 'true';

/** Whether the purchase behind a product came from the sandbox. */
function isSandboxPurchase(subscriber: Subscriber, productId: string | undefined): boolean {
  if (!productId) return false;
  if (subscriber.subscriptions?.[productId]?.is_sandbox) return true;
  return (subscriber.non_subscriptions?.[productId] ?? []).some(p => p.is_sandbox);
}

/** Why the lookup failed, when it did. Null while it has not failed yet. */
let lastSubscriberError: string | null = null;

async function fetchSubscriber(userId: string, secret: string): Promise<Subscriber | null> {
  lastSubscriberError = null;
  try {
    const res = await fetch(
      `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`,
      { headers: { Authorization: `Bearer ${secret}` } },
    );
    if (!res.ok) {
      // Every failure used to become the same null, and the caller turned
      // that into "revenuecat_unavailable" — a sentence that fits a bad key,
      // a rate limit and an outage equally, and tells you which of them it
      // is not at all. Someone whose payment went through deserves better
      // than a word, and so does whoever has to fix it.
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      lastSubscriberError = `http_${res.status}`;
      console.error('revenuecat subscriber lookup failed', res.status, detail);
      return null;
    }
    const body = await res.json().catch(() => null);
    if (!body?.subscriber) {
      lastSubscriberError = 'no_subscriber_in_body';
      console.error('revenuecat returned no subscriber', JSON.stringify(body).slice(0, 300));
      return null;
    }
    return body.subscriber;
  } catch (e) {
    // A thrown fetch is a different fault from a refused one: no network, DNS,
    // a timeout. It used to be indistinguishable.
    lastSubscriberError = `fetch_threw:${String((e as Error)?.message ?? e).slice(0, 120)}`;
    console.error('revenuecat fetch threw', e);
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const rcSecret = Deno.env.get('REVENUECAT_SECRET_KEY');

  const authHeader = req.headers.get('Authorization') || '';
  const asUser = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
  const { data: { user } } = await asUser.auth.getUser();
  if (!user) return json({ ok: false, error: 'unauthorized' }, 401);

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ ok: false, error: 'bad_json' }, 400); }

  const admin0 = createClient(url, service);

  // ── Development unlock ──────────────────────────────────────────────────
  // Testing needs a way to turn Premium on without a store receipt: with a
  // RevenueCat test key there is never a receipt to verify, so every paid
  // feature would be untestable.
  //
  // The switch is a function secret, not a flag in the app. That is the whole
  // point — the old dev path was a client call to a function that granted
  // Premium to anyone who asked, and the only thing between it and production
  // was a __DEV__ check compiled into the binary. Here the server decides, it
  // is off unless ALLOW_DEV_UNLOCK is explicitly "true", and turning it off is
  // a config change rather than a release.
  if (body.dev === true) {
    if (Deno.env.get('ALLOW_DEV_UNLOCK') !== 'true') {
      return json({ ok: false, error: 'dev_unlock_disabled' }, 403);
    }
    const row = {
      user_id: user.id,
      scope: 'platform',
      creator_id: null,
      product_id: 'dev_unlock',
      rc_app_user_id: user.id,
      status: 'active',
      current_period_end: new Date(Date.now() + 32 * 864e5).toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { data: existing } = await admin0.from('entitlements')
      .select('id').eq('user_id', user.id).eq('scope', 'platform').is('creator_id', null).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (existing) await admin0.from('entitlements').update(row).eq('id', existing.id);
    else await admin0.from('entitlements').insert(row);
    return json({ ok: true, dev: true });
  }

  // No key means we cannot verify anything. Refusing is the only safe answer:
  // falling back to "grant it anyway" is precisely the hole this closes.
  if (!rcSecret) return json({ ok: false, error: 'not_configured' }, 503);

  const subscriber = await fetchSubscriber(user.id, rcSecret);
  if (!subscriber) {
    return json({
      ok: false,
      error: 'revenuecat_unavailable',
      // Carried to the client so a failed unlock can be read from the app's
      // own error log instead of needing someone to be watching the function
      // logs at the moment it happens.
      detail: lastSubscriberError,
    }, 502);
  }

  const admin = createClient(url, service);
  const kind = String(body.kind ?? '');

  // ── App Premium ─────────────────────────────────────────────────────────
  if (kind === 'platform') {
    const ent = subscriber.entitlements?.[ENTITLEMENT];
    const active = !!ent && (!ent.expires_date || new Date(ent.expires_date).getTime() > Date.now());
    if (!active) return json({ ok: false, error: 'no_active_entitlement' }, 402);
    if (!ALLOW_SANDBOX && isSandboxPurchase(subscriber, ent?.product_identifier)) {
      return json({ ok: false, error: 'sandbox_purchase_refused' }, 402);
    }

    const row = {
      user_id: user.id,
      scope: 'platform',
      creator_id: null,
      product_id: ent?.product_identifier ?? null,
      rc_app_user_id: user.id,
      status: 'active',
      current_period_end: ent?.expires_date ?? null,
      updated_at: new Date().toISOString(),
    };
    const { data: existing } = await admin.from('entitlements')
      .select('id').eq('user_id', user.id).eq('scope', 'platform').is('creator_id', null).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (existing) await admin.from('entitlements').update(row).eq('id', existing.id);
    else await admin.from('entitlements').insert(row);

    return json({ ok: true });
  }

  // ── A single paid recipe ────────────────────────────────────────────────
  if (kind === 'recipe') {
    const recipeId = String(body.recipeId ?? '');
    const productId = String(body.productId ?? '');
    // Both spellings: recipe_credit_* are the consumables that replaced the
    // non-consumable recipe_unlock_*. The old ids are accepted while they are
    // still on sale, so a build that has not fetched the new offering yet
    // does not have its purchases refused.
    if (!recipeId || !/^recipe_(unlock|credit)_\d{3}$/.test(productId)) {
      return json({ ok: false, error: 'bad_request' }, 400);
    }

    // Tier products carry a price, not a recipe id — RevenueCat cannot tell us
    // *which* recipe was bought. So we count instead: the store says how many
    // times this tier was purchased, the database says how many unlocks were
    // already spent at that tier. One more purchase than spent means this
    // request is paid for. Replaying the call a second time finds the counts
    // equal and is refused.
    //
    // KNOWN GAP — refunds. The store's count can go down; ours never does. A
    // refunded credit lowers `purchases` while the recipe_purchases row stays,
    // so that customer's next purchase at the same tier is refused with
    // `no_unspent_purchase` until they have bought one more than they hold.
    // It needs a refund webhook (REFUND / REFUND_REVERSED) that deletes the
    // matching recipe_purchases row. Until then, a customer reporting "it says
    // I already own it but I don't" after a refund is this, not a store fault.
    const purchases = subscriber.non_subscriptions?.[productId]?.length ?? 0;
    if (purchases === 0) return json({ ok: false, error: 'no_purchase_found' }, 402);
    if (!ALLOW_SANDBOX && isSandboxPurchase(subscriber, productId)) {
      return json({ ok: false, error: 'sandbox_purchase_refused' }, 402);
    }

    const priceCents = Number(productId.slice(-3));
    const { count: spent } = await admin
      .from('recipe_purchases')
      .select('recipe_id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('price_cents', priceCents);

    // Already own this exact recipe: nothing to do, and nothing to charge.
    const { data: owned } = await admin
      .from('recipe_purchases')
      .select('recipe_id').eq('user_id', user.id).eq('recipe_id', recipeId).maybeSingle();
    if (owned) return json({ ok: true, already: true });

    if (purchases <= (spent ?? 0)) return json({ ok: false, error: 'no_unspent_purchase' }, 402);

    const { data: recipe } = await admin
      .from('recipes').select('influencer_id').eq('id', recipeId).maybeSingle();
    if (!recipe) return json({ ok: false, error: 'recipe_not_found' }, 404);

    const { data: snapRow } = await admin.from('recipes').select('*').eq('id', recipeId).single();
    const { error: insErr } = await admin.from('recipe_purchases').insert({
      user_id: user.id,
      recipe_id: recipeId,
      creator_id: recipe.influencer_id,
      price_cents: priceCents,
      recipe_snapshot: snapRow,
    });
    if (insErr) return json({ ok: false, error: insErr.message }, 500);

    await admin.from('purchase_events').insert({
      user_id: user.id,
      event_type: 'RECIPE_PURCHASE',
      product_id: productId,
      price_cents: priceCents,
      net_cents: Math.round(priceCents * (1 - STORE_FEE)),
      currency: 'USD',
      creator_id: recipe.influencer_id,
      occurred_at: new Date().toISOString(),
    });

    return json({ ok: true });
  }

  // ── A subscription to one creator ───────────────────────────────────────
  if (kind === 'creator') {
    const creatorId = String(body.creatorId ?? '');
    const productId = String(body.productId ?? '');
    // Three or four digits: the tier list in lib/pricing.ts runs to
    // creator_sub_1499, and a three-digit pattern refused it — after the
    // customer had already paid. The recipe side has no such tier, so it stays
    // at three; widening it there would let a typo through as a real price.
    if (!creatorId || !/^creator_sub_\d{3,4}$/.test(productId)) {
      return json({ ok: false, error: 'bad_request' }, 400);
    }

    const sub = subscriber.subscriptions?.[productId];
    const active = !!sub && (!sub.expires_date || new Date(sub.expires_date).getTime() > Date.now());
    if (!active) return json({ ok: false, error: 'no_active_subscription' }, 402);
    if (!ALLOW_SANDBOX && isSandboxPurchase(subscriber, productId)) {
      return json({ ok: false, error: 'sandbox_purchase_refused' }, 402);
    }

    // NOTE: a store subscription product can only be active once per account,
    // so this tier can back exactly one creator at a time. Subscribing to a
    // second creator at the same price is not expressible in the current
    // product catalogue — it needs per-creator products or a single product
    // plus server-side creator selection.
    const { data: existing } = await admin.from('entitlements')
      .select('id').eq('user_id', user.id).eq('scope', 'creator').eq('creator_id', creatorId).maybeSingle();

    const row = {
      user_id: user.id,
      scope: 'creator',
      creator_id: creatorId,
      product_id: productId,
      rc_app_user_id: user.id,
      status: 'active',
      current_period_end: sub?.expires_date ?? null,
      updated_at: new Date().toISOString(),
    };
    if (existing) await admin.from('entitlements').update(row).eq('id', existing.id);
    else await admin.from('entitlements').insert(row);

    // Close the race with the webhook.
    //
    // RevenueCat's INITIAL_PURCHASE event and this call are triggered by the
    // same tap and run in parallel. When the webhook wins, it writes the
    // revenue row before the line above exists — and since the creator lives
    // only on that entitlement, it has nothing to attribute the money to and
    // correctly leaves creator_id null rather than guessing.
    //
    // This is the other half of that decision: the instant the creator IS
    // known, any unattributed row for this account and product is given its
    // owner. Scoped to rows that are still null, so a correct attribution is
    // never overwritten, and to this product, so an older membership to a
    // different creator is not swept up.
    //
    // Sandbox rows are left alone. run_payouts() has no notion of
    // environment: it sums net_cents for whoever a row names, so attributing
    // a sandbox membership would compute real money owed for a purchase that
    // charged nobody. Leaving them null keeps them in the platform pool,
    // which pool_share_bps holds at 0% — the harmless place for them.
    await admin.from('purchase_events')
      .update({ creator_id: creatorId })
      .eq('user_id', user.id)
      .eq('product_id', productId)
      .is('creator_id', null)
      .neq('raw->>environment', 'SANDBOX');

    return json({ ok: true });
  }

  return json({ ok: false, error: 'unknown_kind' }, 400);
});
