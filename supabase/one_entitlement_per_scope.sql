-- ============================================================================
-- One platform entitlement per account, enforced rather than assumed.
--
-- The table says:
--
--   unique (user_id, scope, creator_id)
--
-- and for scope = 'platform' creator_id is NULL. Postgres treats NULLs as
-- distinct, so that constraint has never applied to the only scope that every
-- account can have. It reads like a guarantee and is not one.
--
-- Both writers compensate with a manual upsert: select the existing row, then
-- update it or insert. Both use .maybeSingle(), which ERRORS when more than
-- one row matches — the error is swallowed, `data` comes back null, and the
-- code concludes there is no row and inserts another. So the second duplicate
-- guarantees a third, and the third a fourth.
--
-- Found on 2026-12-10: eight rows for one account, scope 'platform', with
-- period ends on consecutive days — 12 to 19 November. A sandbox subscription
-- renewing daily, each renewal adding a row instead of moving one. For a
-- production subscriber it would be one row per month, forever, and every
-- count of "how many people have Premium" would be wrong by the number of
-- renewals rather than by the number of people.
--
-- Run AFTER expire_entitlements.sql.
-- ============================================================================

-- ── 1. How bad is it ───────────────────────────────────────────────────────
select u.email, e.scope, count(*) as rows
from public.entitlements e
join auth.users u on u.id = e.user_id
where e.creator_id is null
group by u.email, e.scope
having count(*) > 1
order by count(*) desc;


-- ── 2. Keep one, drop the rest ─────────────────────────────────────────────
begin;

-- The survivor is the row that grants the most access: active before expired,
-- then the furthest-away period end. Deleting the wrong one would take access
-- from somebody who still has it, and no ordering here can give access to
-- somebody who does not.
with ranked as (
  select id,
         row_number() over (
           partition by user_id, scope
           order by (status = 'active') desc,
                    current_period_end desc nulls first,
                    updated_at desc
         ) as rn
  from public.entitlements
  where creator_id is null
)
delete from public.entitlements e
using ranked r
where e.id = r.id and r.rn > 1;

-- What the table meant all along. A partial index rather than NULLS NOT
-- DISTINCT on the constraint: it says exactly which rows it governs, it works
-- on every version, and it leaves the creator-scoped rows — where creator_id
-- is a real value and the original constraint does apply — untouched.
create unique index if not exists entitlements_one_per_scope
  on public.entitlements (user_id, scope)
  where creator_id is null;

commit;


-- ── 3. Verify ──────────────────────────────────────────────────────────────
-- Must return no rows.
select user_id, scope, count(*)
from public.entitlements
where creator_id is null
group by user_id, scope
having count(*) > 1;

-- And the insert that used to pile up will now fail loudly instead, which is
-- what the manual upsert in verify-purchase and revenuecat-webhook needed all
-- along: something that says no.
