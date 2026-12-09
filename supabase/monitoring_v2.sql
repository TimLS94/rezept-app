-- ============================================================================
-- admin_health_v2() — the dashboard reading, extended.
--
-- A SECOND function rather than a replacement of admin_health(), and the
-- name is the whole point. This file only ever CREATES something: it does
-- not touch a single row, a single table, or the function the live app is
-- already calling. Running it against production changes nothing that is
-- running, because until a build asks for admin_health_v2 by name, nothing
-- does. The app asks for v2 first and falls back to admin_health, so an
-- un-migrated database keeps working and a migrated one needs no coordination
-- with the app release.
--
-- Undo, in full:   drop function public.admin_health_v2(int);
-- Nothing depends on it, so dropping it cannot break anything either.
--
-- The first one answered "is anything on fire". This one also answers "who is
-- here, who pays, and for what" — the questions you actually ask on a Monday.
--
-- Three things it fixes rather than adds, because the old numbers were not
-- wrong so much as unanswerable:
--
--  1. active_premium counted every row with status = 'active'. Nothing ever
--     sweeps that column: sync-entitlements expires a row only for the one
--     user it is running for, when that user opens the app. A subscription
--     that lapsed in October still reads 'active' in December. Every premium
--     figure here therefore also requires current_period_end to be in the
--     future, and the rows that fail that test are reported separately as
--     premium_stale instead of being quietly counted as customers.
--
--  2. 'comped' was computed and never displayed. Paid and free now arrive as
--     two separate numbers that cannot be confused for one another.
--
--  3. creator_subscribers is a FOLLOW table — any signed-in account may
--     insert into it, and it has never involved money. Counting it as
--     "creator subscriptions" would read follows as revenue. Paid creator
--     access lives in entitlements with scope = 'creator'. Both are here,
--     named for what they are.
--
-- Windowed by p_hours: signups, logins, cooks, imports, fridge_scans,
-- recipes_bought*, gross_cents, net_cents, refunds.
-- Everything else is a standing total, because "how many customers do I have"
-- is not a question about the last 24 hours.
--
-- Safe to run on a database that never got creator_pricing.sql: a missing
-- table reports null, which the dashboard renders as — rather than as 0.
--
-- Run in the Supabase SQL Editor. monitoring.sql stays exactly as it is.
-- ============================================================================

begin;

create or replace function public.admin_health_v2(p_hours int default 24)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  is_admin        boolean;
  since           timestamptz := now() - make_interval(hours => p_hours);
  v_logins        int;
  v_recipes_n     int;
  v_recipes_cents int;
  v_recipes_all   int;
  v_follows       int;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  -- Logins come from auth.users, which only a security-definer function can
  -- read. last_sign_in_at is one timestamp per account, so this is "accounts
  -- that signed in during the window", not a session count: someone who
  -- opened the app four times counts once.
  select count(*) into v_logins
  from auth.users where last_sign_in_at > since;

  -- recipe_purchases arrived with creator_pricing.sql and is not on every
  -- database. Null travels to the screen as — ; a zero here would claim
  -- "nobody bought a recipe" when the truth is "nothing can be counted".
  if to_regclass('public.recipe_purchases') is not null then
    execute format(
      'select count(*), coalesce(sum(price_cents), 0) from public.recipe_purchases where created_at > %L',
      since) into v_recipes_n, v_recipes_cents;
    execute 'select count(*) from public.recipe_purchases' into v_recipes_all;
  end if;

  if to_regclass('public.creator_subscribers') is not null then
    execute 'select count(*) from public.creator_subscribers' into v_follows;
  end if;

  return jsonb_build_object(
    'ok', true,
    'since', since,
    'hours', p_hours,

    'ops', coalesce((
      select jsonb_agg(x order by x->>'calls' desc) from (
        select jsonb_build_object(
                 'op', op,
                 'calls', count(*),
                 'failed', count(*) filter (where not ok),
                 'failure_rate', round(100.0 * count(*) filter (where not ok) / greatest(count(*), 1), 1),
                 'p50_ms', percentile_disc(0.5) within group (order by duration_ms),
                 'p95_ms', percentile_disc(0.95) within group (order by duration_ms),
                 'top_error', (
                   select error from public.service_events e2
                   where e2.op = e.op and not e2.ok and e2.created_at > since
                   group by error order by count(*) desc limit 1)
               ) as x
        from public.service_events e
        where created_at > since
        group by op
      ) t), '[]'::jsonb),

    'errors', coalesce((
      select jsonb_agg(x order by x->>'count' desc) from (
        select jsonb_build_object(
                 'message', message, 'kind', kind, 'count', count(*),
                 'users', count(distinct user_id), 'last_seen', max(created_at),
                 'update_id', max(update_id)) as x
        from public.app_errors
        where created_at > since
        group by message, kind
        order by count(*) desc limit 15
      ) t), '[]'::jsonb),

    'usage', jsonb_build_object(
      'total_users', (select count(*) from public.profiles),
      'signups',     (select count(*) from public.profiles where created_at > since),
      'logins',      v_logins,
      'creators',    (select count(*) from public.profiles where role = 'creator'),
      'cooks',       (select count(*) from public.cook_log where created_at > since),
      'recipes_saved', (select count(*) from public.my_recipes where created_at > since),
      'imports',     (select count(*) from public.recipe_imports where created_at > since),
      'fridge_scans',(select count(*) from public.fridge_scans where created_at > since)
    ),

    'money', jsonb_build_object(
      -- ── Premium ────────────────────────────────────────────────────────
      -- Unexpired AND bought from a real store. This is the customer count.
      'premium_paid', (
        select count(*) from public.entitlements
        where scope = 'platform' and status = 'active'
          and (current_period_end is null or current_period_end > now())
          and store in ('app_store', 'play_store')),

      -- Unexpired, but nobody paid. Defined as the COMPLEMENT of paid rather
      -- than as a list of known freebies, and that is a correction: the list
      -- was store = 'test' / product_id = 'dev_unlock' / store is null, and
      -- it silently lost every row written by creator_premium_and_instagram_
      -- cap.sql, which comps creators with store = 'creator' and product_id
      -- = 'creator-comp'. Those rows matched neither bucket and vanished
      -- from a screen whose entire job is that nothing vanishes. Anything
      -- that is not a real store receipt is a comp, including the next
      -- mechanism nobody has invented yet.
      'premium_comped', (
        select count(*) from public.entitlements
        where scope = 'platform' and status = 'active'
          and (current_period_end is null or current_period_end > now())
          and (store is null or store not in ('app_store', 'play_store'))),

      -- Rows still marked active whose period ended. Not customers. A number
      -- that climbs on its own is the sweep nobody wrote making itself felt.
      'premium_stale', (
        select count(*) from public.entitlements
        where scope = 'platform' and status = 'active'
          and current_period_end is not null and current_period_end <= now()),

      -- Kept so an old screen against a new database keeps working. It is the
      -- figure the first edition showed, and it is the one to stop quoting.
      'active_premium', (
        select count(*) from public.entitlements
        where scope = 'platform' and status = 'active'),

      -- ── Creators ───────────────────────────────────────────────────────
      -- Paid access to a creator. Service-role writes only.
      'creator_subs_paid', (
        select count(*) from public.entitlements
        where scope = 'creator' and status = 'active'
          and (current_period_end is null or current_period_end > now())),
      -- Free follows. Client-writable. Reach, not revenue.
      'creator_follows', v_follows,

      -- ── Single recipes ─────────────────────────────────────────────────
      'recipes_bought',       v_recipes_n,      -- in the window
      'recipes_bought_cents', v_recipes_cents,  -- in the window
      'recipes_bought_total', v_recipes_all,    -- all time

      -- ── Cash ───────────────────────────────────────────────────────────
      -- Three buckets, because there are three kinds of row and folding any
      -- two together produces a wrong number.
      --
      --   PRODUCTION  a RevenueCat webhook that says so. Real money.
      --   SANDBOX     also a webhook. App Review and every TestFlight
      --               purchase live here, a sandbox month lasts minutes, so
      --               renewals pile up: 34 of them came to $181.22 against
      --               $7.98 of real revenue.
      --   null        no environment recorded at all. These are OUR rows:
      --               verify-purchase and buy_recipe() write RECIPE_PURCHASE
      --               directly and never store the webhook payload, so there
      --               is nothing to read. A sandbox recipe purchase is
      --               indistinguishable from a real one here.
      --
      -- Taking is PRODUCTION alone. The third bucket is reported rather than
      -- guessed at: coalescing it to PRODUCTION would have added $7.94 of
      -- possibly-test money to the takings, and coalescing it to SANDBOX
      -- would hide real recipe sales the day they start.
      'gross_cents', (select coalesce(sum(price_cents), 0) from public.purchase_events
                      where occurred_at > since and raw->>'environment' = 'PRODUCTION'),
      'net_cents',   (select coalesce(sum(net_cents), 0) from public.purchase_events
                      where occurred_at > since and raw->>'environment' = 'PRODUCTION'),
      'purchases',   (select count(*) from public.purchase_events
                      where occurred_at > since and raw->>'environment' = 'PRODUCTION'),
      -- Shown rather than hidden: sandbox traffic is how you see that App
      -- Review is testing you, and its absence during a review is itself news.
      'sandbox_events', (select count(*) from public.purchase_events
                         where occurred_at > since and raw->>'environment' = 'SANDBOX'),
      'unverified_events', (select count(*) from public.purchase_events
                            where occurred_at > since and raw->>'environment' is null),
      'unverified_cents',  (select coalesce(sum(price_cents), 0) from public.purchase_events
                            where occurred_at > since and raw->>'environment' is null),
      -- Refunds matter twice over here: a refunded recipe credit is a known
      -- open bug (it blocks the next purchase at that tier), so this is an
      -- early warning, not just an accounting line.
      'refunds',     (select count(*) from public.purchase_events
                      where occurred_at > since and coalesce(event_type, '') ilike '%refund%'),

      'payouts_pending', (select count(*) from public.creator_payouts where status = 'pending')
    ));
end; $$;

revoke all on function public.admin_health_v2(int) from public, anon;
grant execute on function public.admin_health_v2(int) to authenticated;

commit;

-- ── What the 13 of 2026-12-09 actually were ────────────────────────────────
--   app_store  spoondrop_premium_monthly   9   of which 8 expired
--   creator    creator-comp                3   of which 0 expired
--   app_store  spoondrop_premium_yearly    1   of which 1 expired
--
-- So: premium_paid 1, premium_comped 3, premium_stale 9. One paying account,
-- three comped creators, nine rows nobody expires. The figure the first
-- edition showed — 13 — was the sum of all three, and none of those three
-- means what "13 premium active" sounds like it means.
