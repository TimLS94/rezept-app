-- ============================================================================
-- Paying creators by hand, and recording that you did.
--
-- run_payouts() freezes what a creator earned in a month and writes a row with
-- status 'pending'. It deliberately stops there, because how the money
-- physically moves is not a decision a SQL function should make — see the note
-- at the bottom of payout_run.sql. Until now the only way past that point was
-- an UPDATE typed into the SQL editor.
--
-- This is the other half: an admin sees what is owed, sends the money however
-- they send money, and records the reference. No Stripe, no balance to top up,
-- no identity documents for a creator to upload before they can be paid.
--
-- ── When to stop doing it this way ─────────────────────────────────────────
-- Not when the transfers get tedious — when the tax forms start. A New York
-- LLC paying a US person $600 or more in a year needs a W-9 on file and issues
-- a 1099-NEC; a non-US person needs a W-8BEN. That paperwork is most of what
-- Stripe Connect is actually for. The trigger for moving to it is a creator
-- approaching $600 a year, not a number of bank transfers.
--
-- ── Marking paid is close to irreversible ──────────────────────────────────
-- run_payouts() refuses to recompute a period already marked paid: "A figure
-- someone has been paid against must never move underneath them." So marking
-- a row paid freezes that month for that creator for good. The screen asks
-- before it does it, and this function refuses to do it twice.
--
-- Run in the Supabase SQL Editor.
-- ============================================================================

begin;

-- stripe_transfer_id already exists and stays for the day Connect is used.
-- A bank reference does not belong in it: a column named for one payment rail
-- holding identifiers from another is how somebody later reconciles the wrong
-- thing against the wrong system.
alter table public.creator_payouts
  add column if not exists paid_reference text,
  add column if not exists paid_method    text,
  add column if not exists paid_at        timestamptz,
  add column if not exists paid_by        uuid references public.profiles(id);


-- ── What is owed, with names attached ──────────────────────────────────────
-- creator_payouts is readable only by the creator it belongs to ("Creators
-- view own payouts"), which is right and leaves an admin unable to select it.
create or replace function public.admin_payouts(p_status text default 'pending')
returns jsonb language plpgsql security definer set search_path = public as $$
declare is_admin boolean;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  return jsonb_build_object('ok', true, 'payouts', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', cp.id,
             'creator_id', cp.creator_id,
             'creator', coalesce(nullif(p.full_name, ''), u.email),
             'email', u.email,
             'period_start', cp.period_start,
             'period_end', cp.period_end,
             'gross_cents', cp.gross_cents,
             'platform_fee_cents', cp.platform_fee_cents,
             'net_cents', cp.net_cents,
             'status', cp.status,
             'paid_at', cp.paid_at,
             'paid_method', cp.paid_method,
             'paid_reference', cp.paid_reference
           ) order by cp.period_start desc, cp.net_cents desc)
    from public.creator_payouts cp
    join public.profiles p on p.id = cp.creator_id
    join auth.users u on u.id = cp.creator_id
    where p_status is null or cp.status = p_status
  ), '[]'::jsonb));
end; $$;

grant execute on function public.admin_payouts(text) to authenticated;


-- ── Record that it was sent ────────────────────────────────────────────────
create or replace function public.admin_mark_payout_paid(
  p_id uuid, p_reference text, p_method text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare is_admin boolean; cur text;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  select status into cur from public.creator_payouts where id = p_id;
  if cur is null then
    return jsonb_build_object('ok', false, 'error', 'no_such_payout');
  end if;
  if cur = 'paid' then
    -- Not an error worth hiding: two admins, or two taps, and the second one
    -- must not quietly overwrite the first one's reference.
    return jsonb_build_object('ok', false, 'error', 'already_paid');
  end if;

  -- A reference is required, and that is the point of the whole file. "Paid"
  -- without a way to find the transfer again is a claim, not a record — and
  -- the creator is the one who has to take it on trust.
  if coalesce(btrim(p_reference), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'needs_reference');
  end if;

  update public.creator_payouts
  set status = 'paid',
      paid_reference = left(btrim(p_reference), 200),
      paid_method = left(nullif(btrim(coalesce(p_method, '')), ''), 60),
      paid_at = now(),
      paid_by = auth.uid()
  where id = p_id;

  return jsonb_build_object('ok', true);
end; $$;

grant execute on function public.admin_mark_payout_paid(uuid, text, text) to authenticated;

commit;

-- ── The monthly rhythm ─────────────────────────────────────────────────────
-- Closing a month stays in this editor on purpose. It is the step that decides
-- what people are owed, it can only be done once a month has actually ended,
-- and it should be a deliberate act rather than a button someone can lean on:
--
--   select public.run_payouts('2026-12-01');   -- not before 2027-01-01
--
-- Then the rows appear under Payouts in the admin dashboard, and marking them
-- paid happens there.
