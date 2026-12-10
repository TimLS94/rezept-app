-- ============================================================================
-- The sweep nobody wrote.
--
-- `entitlements.status` is what every gate in the system reads:
--
--   lib/auth.tsx                    scope='platform' and status='active'
--   get_recipe_full.sql:29          status='active'
--   cookbook_saves.sql:76           status='active'
--   cookbook_respects_paywall.sql:74  status='active'
--   creator_pricing.sql:135         status='active'
--
-- Not one of them looks at current_period_end, and nothing sets status to
-- 'expired' on its own. sync-entitlements does it for exactly one account,
-- when that account opens the app; revenuecat-webhook does it when an
-- EXPIRATION event arrives. So a subscription whose period ended keeps full
-- access until one of those two happens to fire — and if the webhook is
-- missed (an outage, a misconfiguration, a verify_jwt that was switched back
-- on) it never fires at all, and the access is permanent.
--
-- Nine such rows exist today. They are sandbox leftovers rather than paying
-- customers, which is luck, not design: the same mechanism applies to a real
-- subscriber who cancels.
--
-- ── Why this and not five edited gates ─────────────────────────────────────
-- Adding `and current_period_end > now()` to five functions means five places
-- to keep right, five chances to forget the NULL case, and a sixth gate
-- written next month that forgets all of it. The column is what is wrong.
-- Fixing it makes every existing gate correct without touching one of them,
-- and makes `status = 'active'` mean what every reader already assumed.
--
-- NULL current_period_end is treated as valid and never expired. verify-purchase
-- writes null when RevenueCat reports no expiry date, and a non-renewing
-- purchase legitimately has none — guessing the other way would revoke access
-- somebody paid for.
-- ============================================================================

-- ── 1. Look before you write ───────────────────────────────────────────────
-- Everyone who would lose access. Read this list before running step 2: a
-- name you recognise as a paying customer means something else is wrong and
-- this is not the fix.
select u.email,
       e.scope,
       e.product_id,
       coalesce(e.store, '(none)') as store,
       e.current_period_end,
       age(now(), e.current_period_end) as expired_for
from public.entitlements e
join auth.users u on u.id = e.user_id
where e.status = 'active'
  and e.current_period_end is not null
  and e.current_period_end <= now()
order by e.current_period_end;


-- ── 2. The sweep ───────────────────────────────────────────────────────────
begin;

create or replace function public.expire_stale_entitlements()
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.entitlements
  set status = 'expired', updated_at = now()
  where status = 'active'
    and current_period_end is not null
    and current_period_end <= now();
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'expired', n, 'at', now());
end; $$;

-- Nobody but the service role and the scheduler. It revokes access; a client
-- that could call it could revoke somebody else's by exhausting nothing more
-- than patience.
revoke all on function public.expire_stale_entitlements() from public, anon, authenticated;

-- Run it once now.
select public.expire_stale_entitlements();

commit;


-- ── 3. Keep it swept ───────────────────────────────────────────────────────
-- Hourly is plenty: the worst case is sixty minutes of access after a period
-- ends, which is shorter than the delay a missed webhook already causes, and
-- a subscription that lapsed an hour ago is not a crisis.
--
-- pg_cron is available in Supabase (Database → Extensions). alerts.sql uses
-- the same pattern.
--
--   create extension if not exists pg_cron;
--
--   select cron.schedule('spoondrop-expire-entitlements', '17 * * * *', $cron$
--     select public.expire_stale_entitlements();
--   $cron$);
--
-- Minute 17 rather than 0: everything else anybody schedules runs on the
-- hour, and a database has better things to do at that moment.
--
-- To check it afterwards:
--   select jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details
--     where jobname = 'spoondrop-expire-entitlements' order by start_time desc limit 5;
