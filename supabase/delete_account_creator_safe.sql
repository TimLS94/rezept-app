-- ============================================================================
-- Deleting a creator account without taking other people's things with it.
--
-- delete_account() has always done two statements:
--
--   delete from public.recipes where influencer_id = auth.uid();
--   delete from auth.users where id = auth.uid();
--
-- For somebody who only cooks, that is right and complete. For a creator it
-- reaches further than the confirmation dialog admits, and two of those
-- reaches cost somebody money.
--
-- ── What is already safe ───────────────────────────────────────────────────
-- Purchases. purchases_survive_deletion.sql snapshotted every purchase into
-- recipe_purchases.recipe_snapshot and changed the foreign key from cascade to
-- set null, so a buyer keeps the recipe and the receipt when the original goes.
-- VERIFY THAT FILE HAS RUN before relying on it:
--
--   select (select count(*) from information_schema.columns
--             where table_name = 'recipe_purchases'
--               and column_name = 'recipe_snapshot')            as snapshot_column,
--          (select confdeltype from pg_constraint
--             where conname = 'recipe_purchases_recipe_id_fkey') as fk_on_delete;
--
--   Wanted: snapshot_column 1, fk_on_delete 'n' (set null).
--   'c' means cascade and purchases are still destroyed on deletion — run
--   purchases_survive_deletion.sql first and do not run this file until then.
--
-- ── What is not safe, and what this file does about it ─────────────────────
--  1. creator_payouts.creator_id cascades. A creator with money owed deletes
--     the record of it along with the account — their own money, gone to a
--     tap. This refuses to proceed while a payout is pending and says so.
--
--  2. entitlements.creator_id cascades. Members lose access immediately, and
--     Apple keeps charging them: a store subscription is cancelled only by
--     the subscriber, never by us and never by the creator. Nothing here can
--     stop that. What it can do is turn the membership off first so nobody
--     else joins, count who is affected, and hand that number back so the app
--     can say it out loud instead of letting it happen quietly.
--
-- Run in the Supabase SQL Editor.
-- ============================================================================

begin;

-- The return type changes from void to jsonb, and Postgres will not replace a
-- function's return type in place.
drop function if exists public.delete_account();

create function public.delete_account()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  pending int;
  owed    int;
  members int;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;

  -- Money first. Deleting an account is irreversible and so is losing a
  -- payout, but only one of the two is something the person meant to do.
  select count(*), coalesce(sum(net_cents), 0)
    into pending, owed
  from public.creator_payouts
  where creator_id = uid and status = 'pending';

  if pending > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'payout_pending',
      'payouts', pending,
      'net_cents', owed);
  end if;

  -- Who is paying for access to this creator right now. Counted before
  -- anything is deleted, because afterwards there is nothing left to count.
  select count(*) into members
  from public.entitlements
  where scope = 'creator' and creator_id = uid and status = 'active';

  -- Close the shop before leaving it: no new memberships from this moment,
  -- whatever happens to the rest of the statement.
  update public.profiles
  set subscription_enabled = false
  where id = uid;

  delete from public.recipes where influencer_id = uid;
  delete from auth.users where id = uid;  -- cascades to profiles + children

  return jsonb_build_object('ok', true, 'members_affected', members);
end; $$;

revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;

commit;

-- ── Undo ───────────────────────────────────────────────────────────────────
-- This replaces one function and touches no table, no column and no row, so
-- going back is replacing it again with what was there before:
--
--   begin;
--   drop function if exists public.delete_account();
--   create function public.delete_account()
--   returns void language plpgsql security definer set search_path = public as $$
--   begin
--     if auth.uid() is null then
--       raise exception 'not signed in' using errcode = '28000';
--     end if;
--     delete from public.recipes where influencer_id = auth.uid();
--     delete from auth.users where id = auth.uid();
--   end; $$;
--   revoke all on function public.delete_account() from public, anon;
--   grant execute on function public.delete_account() to authenticated;
--   commit;
--
-- ── Order it against the app release ───────────────────────────────────────
-- The return type goes from void to jsonb. A client that ignores the return
-- value is unaffected, and the old one does: it reads `error` and nothing
-- else, so a successful deletion behaves exactly as before.
--
-- The refusal is the case to think about. When this function declines because
-- a payout is pending it returns {ok:false} WITHOUT raising, so an old client
-- sees no error, signs out, and tells somebody their account is gone when it
-- is not. Ship the app update first, then run this.
--
-- That path cannot fire before run_payouts() has written a pending row, which
-- is January at the earliest — so the window is wide. It is still the wrong
-- way round.
--
-- ── Still unsolved, and not solvable here ──────────────────────────────────
-- A member whose creator has left keeps being billed by Apple until they
-- cancel it themselves. We cannot cancel a store subscription on somebody's
-- behalf, and we have no channel to tell them — no push, no email. Until
-- there is one, the only honest handling is the creator telling their own
-- members, which is why the app now asks them to.
