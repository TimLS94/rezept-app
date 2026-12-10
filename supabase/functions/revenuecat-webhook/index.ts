// RevenueCat webhook → Supabase.
// Writes entitlements (access) + purchase_events (revenue) with the service-role
// key so it bypasses RLS. Configure in RevenueCat → Integrations → Webhooks:
//   URL:     https://<project-ref>.functions.supabase.co/revenuecat-webhook
//   Header:  Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>
//
// Required function secrets (supabase secrets set ...):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, REVENUECAT_WEBHOOK_SECRET
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Net proceeds assumption (US market). Adjust per market if needed.
const STORE_FEE = 0.15;      // Small-Business 15 % (use 0.30 above $1M/yr)

const ACTIVE = ['INITIAL_PURCHASE', 'RENEWAL', 'PRODUCT_CHANGE', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE'];

Deno.serve(async (req) => {
  // 1. Auth: shared secret in the Authorization header.
  const secret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET');
  const auth = req.headers.get('Authorization') || '';
  if (!secret || auth !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 });
  }

  let body: any;
  try { body = await req.json(); } catch { return new Response('Bad Request', { status: 400 }); }
  const e = body?.event;
  if (!e) return new Response('No event', { status: 400 });

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const userId: string | undefined = e.app_user_id;
  const type: string = e.type;
  const priceCents = e.price != null ? Math.round(Number(e.price) * 100) : null;
  const netCents = priceCents != null
    ? Math.round(priceCents * (1 - STORE_FEE))
    : null;
  const store = e.store === 'APP_STORE' ? 'app_store' : e.store === 'PLAY_STORE' ? 'play_store' : (e.store ?? null);
  const periodEnd = e.expiration_at_ms ? new Date(e.expiration_at_ms).toISOString() : null;
  const occurredAt = e.purchased_at_ms ? new Date(e.purchased_at_ms).toISOString() : new Date().toISOString();

  // Classified here rather than further down, because the revenue row below
  // needs to know what was bought before it can record who earned it. The
  // reasoning behind classifying by what a product is NOT is in the block
  // above the entitlement write.
  const productId: string | null = e.product_id ?? null;
  const isCreatorSub = !!productId && /^creator_sub_\d{3,4}$/.test(productId);
  const isRecipeOneOff = !!productId && /^recipe_(credit|unlock)_\d{3}$/.test(productId);
  const isPlatformProduct = !!productId && !isCreatorSub && !isRecipeOneOff;

  // ── Which creator a membership paid for ──────────────────────────────────
  //
  // The tier product (`creator_sub_499`) names a price, not a person. Apple
  // has no idea which creator was subscribed to, so neither does RevenueCat,
  // so neither does this webhook. verify-purchase does: the app tells it at
  // purchase time, and it writes the creator onto the entitlement. Reading it
  // back is the only place that knowledge still exists when a renewal lands
  // thirty days later.
  //
  // It was simply missing from the insert below, so every membership — the
  // first purchase and every renewal after it — was recorded with a NULL
  // creator_id. run_payouts() reads precisely that column: NULL counts as
  // platform revenue (payout_run.sql, line 69) and a set value is what a
  // creator directly earned (line 91). Never setting it meant every creator's
  // direct earnings computed to zero while the money sat in a pool that
  // pool_share_bps holds at 0%. Nothing failed and no row was missing — the
  // payout was simply always $0.00.
  //
  // Sandbox events are never attributed, and that filter was missing here
  // while verify-purchase had it. run_payouts() has no notion of environment:
  // it sums net_cents for whoever a row names. A TestFlight membership — a
  // sandbox month, renewing every few minutes, charging nobody — would have
  // computed as real money owed to a real creator. The same trap this file's
  // companion, backfill_creator_attribution.sql, was written to avoid.
  const isSandbox = String(e.environment ?? '').toUpperCase() === 'SANDBOX';

  let creatorId: string | null = null;
  if (isCreatorSub && userId && !isSandbox) {
    const { data: ent } = await supabase
      .from('entitlements')
      .select('creator_id')
      .eq('user_id', userId)
      .eq('scope', 'creator')
      .eq('product_id', productId)
      .not('creator_id', 'is', null)
      .limit(1)
      .maybeSingle();
    creatorId = (ent?.creator_id as string | undefined) ?? null;
    // Still null means this event overtook verify-purchase — the entitlement
    // that carries the creator has not been written yet. Left null here on
    // purpose and backfilled by verify-purchase the moment it does write it,
    // rather than guessing at a creator and attributing money to the wrong
    // person. A wrong attribution is worse than a late one.
  }

  // 2. Revenue audit (immutable) — only for money-moving events.
  if (priceCents && priceCents > 0 && userId) {
    await supabase.from('purchase_events').insert({
      user_id: userId,
      event_type: type,
      product_id: e.product_id ?? null,
      store,
      price_cents: priceCents,
      net_cents: netCents,
      currency: e.currency ?? 'USD',
      creator_id: creatorId,
      occurred_at: occurredAt,
      raw: e,
    });
  }

  // 3. Entitlement (access).
  //
  // WHICH entitlement a purchase grants is decided by the product, not by the
  // fact that a purchase happened. This block used to write scope 'platform'
  // for every event, whatever was bought. Two ways that gave the app away:
  //
  //   creator_sub_499   a $4.99 membership to one creator unlocked all of
  //                     Premium, so nobody ever needed to buy Premium.
  //   recipe_credit_099 a single $0.99 recipe did the same, because Apple
  //                     reports consumables as NON_RENEWING_PURCHASE, which
  //                     sits in ACTIVE below.
  //
  // It also meant a creator membership could never end: EXPIRATION expired the
  // platform row and never touched the creator one.
  // Classified by what a product is NOT, deliberately. An allowlist of premium
  // ids would have to name a string that lives in App Store Connect and
  // nowhere in this repo: store/appstore-metadata.md records `premium_monthly`
  // and the store actually sells `spoondrop_premium_monthly`, so an allowlist
  // built from that note would have cut off a paying subscriber. Creator tiers
  // and recipe credits are defined in lib/pricing.ts, so they are the side
  // that can be matched reliably — and they are the side that caused the bug.
  //
  // The cost is that a product type added later defaults to Premium. That is
  // the safer default of the two (it never denies access someone paid for),
  // but it is a default, so a new kind of product belongs in this block.
  // (productId, isCreatorSub, isRecipeOneOff and isPlatformProduct are worked
  // out above, before the revenue row — it needs the classification too.)

  if (userId && (isPlatformProduct || isCreatorSub)) {
    let status: string | null = null;
    if (ACTIVE.includes(type)) status = 'active';
    else if (type === 'BILLING_ISSUE') status = 'grace';
    else if (type === 'EXPIRATION') status = 'expired';
    else if (type === 'CANCELLATION') status = null; // auto-renew off, keep access until expiry

    if (status && isPlatformProduct) {
      // Manual upsert: onConflict can't dedupe on a NULL creator_id, so match the
      // existing platform row by hand and update it, otherwise insert.
      const row = {
        user_id: userId,
        scope: 'platform',
        creator_id: null,
        product_id: productId,
        store,
        rc_app_user_id: userId,
        status,
        current_period_end: periodEnd,
        updated_at: new Date().toISOString(),
      };
      const { data: existing } = await supabase
        .from('entitlements')
        .select('id')
        .eq('user_id', userId)
        .eq('scope', 'platform')
        .is('creator_id', null)
        // order + limit before maybeSingle, because maybeSingle ERRORS on
        // more than one row rather than returning the first. The error was
        // swallowed, `data` came back null, this concluded there was no row
        // and inserted another — so the second duplicate guaranteed a third.
        // Eight rows for one account, one per day, before anyone noticed.
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing) {
        await supabase.from('entitlements').update(row).eq('id', existing.id);
      } else {
        await supabase.from('entitlements').insert(row);
      }
    } else if (status && isCreatorSub) {
      // RevenueCat does not know which creator was paid for — the tier product
      // carries no creator id. verify-purchase wrote that row at purchase time
      // with the creator attached, so renewals and expiry update it in place
      // and never invent one. No row yet means the purchase has not been
      // verified yet; verify-purchase creates it, so there is nothing to do.
      const { data: rows } = await supabase
        .from('entitlements')
        .select('id')
        .eq('user_id', userId)
        .eq('scope', 'creator')
        .eq('product_id', productId);
      for (const r of rows ?? []) {
        await supabase.from('entitlements').update({
          status,
          store,
          rc_app_user_id: userId,
          current_period_end: periodEnd,
          updated_at: new Date().toISOString(),
        }).eq('id', r.id);
      }
    }
  }

  return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
});
