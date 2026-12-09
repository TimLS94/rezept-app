-- ============================================================================
-- Give the existing membership revenue its creator back. (One-off.)
--
-- revenuecat-webhook inserted into purchase_events without creator_id, so
-- every creator membership ever sold — the first purchase and all its
-- renewals — was recorded with that column NULL.
--
-- run_payouts() reads exactly that column to decide who earned what:
--
--   payout_run.sql:69   creator_id is null      → platform pool revenue
--   payout_run.sql:91   creator_id is not null  → that creator's direct earnings
--
-- So a creator's direct earnings always computed to zero, and the money sat
-- in a pool that pool_share_bps holds at 0%. Nothing errored and no row was
-- missing; the payout was simply always $0.00. The fix is deployed in the two
-- functions. This repairs what was written before it.
--
-- ── Why only PRODUCTION rows ───────────────────────────────────────────────
-- run_payouts() has no notion of environment: it sums net_cents for whoever a
-- row names. purchase_events currently holds 34 sandbox RENEWALs worth
-- $181.22 against $7.98 of real revenue, because a sandbox month lasts
-- minutes and renews daily. Attributing those would compute real money owed
-- for purchases that charged nobody.
--
-- Left NULL, they stay in the platform pool at 0% and cost nothing. That is
-- the whole safeguard, and it is worth knowing it is a side effect rather
-- than a design: if run_payouts() is ever given an environment filter, this
-- file's WHERE clause is the second place that knowledge lives.
--
-- Idempotent: only ever touches rows that are still NULL.
-- ============================================================================

-- ── 1. Look before you write ───────────────────────────────────────────────
select pe.occurred_at,
       pe.product_id,
       pe.price_cents / 100.0 as usd,
       coalesce(pe.raw->>'environment', '(keine)') as umgebung,
       u.email                                    as kaeufer,
       c.email                                    as creator_bekommt
from public.purchase_events pe
join auth.users u on u.id = pe.user_id
left join public.entitlements e
       on e.user_id = pe.user_id
      and e.scope = 'creator'
      and e.product_id = pe.product_id
      and e.creator_id is not null
left join auth.users c on c.id = e.creator_id
where pe.creator_id is null
  and pe.product_id ~ '^creator_sub_[0-9]{3,4}$'
order by pe.occurred_at desc;

-- Rows where `creator_bekommt` is empty cannot be repaired from here: no
-- entitlement names a creator for that account and product, so the only
-- record of who was subscribed to is gone. Expected for sandbox test rows,
-- and a real problem if it ever appears on a PRODUCTION one.


-- ── 2. The repair ──────────────────────────────────────────────────────────
begin;

update public.purchase_events pe
set creator_id = e.creator_id
from public.entitlements e
where pe.creator_id is null
  and pe.product_id ~ '^creator_sub_[0-9]{3,4}$'
  and pe.raw->>'environment' = 'PRODUCTION'
  and e.user_id = pe.user_id
  and e.scope = 'creator'
  and e.product_id = pe.product_id
  and e.creator_id is not null;

commit;


-- ── 3. What it should now say ──────────────────────────────────────────────
-- For 2026-12-09 this is one row: the $4.99 creator_sub_499 bought on
-- 2026-12-08 by info@timeoutsociety.com. $4.99 less Apple's 15% is $4.24;
-- less the platform's 25% the creator is owed $3.18 for December.
select coalesce(c.email, '(platform pool)') as creator,
       count(*)                             as events,
       sum(pe.net_cents) / 100.0            as net_usd
from public.purchase_events pe
left join auth.users c on c.id = pe.creator_id
where pe.product_id ~ '^creator_sub_[0-9]{3,4}$'
  and coalesce(pe.raw->>'environment', 'PRODUCTION') = 'PRODUCTION'
group by 1
order by net_usd desc;

-- Then, and only then, a month can be closed:
--   select public.run_payouts('2026-12-01');   -- not before 2027-01-01
