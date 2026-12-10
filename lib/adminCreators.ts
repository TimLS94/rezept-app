// Admin tools for the stage before there is anything to administer: making
// the first creators, and preparing recipes for them.
//
// Every call here lands on a SECURITY DEFINER function that checks the admin
// role in the database. Nothing is enforced on this side — a screen that hides
// a button is a courtesy, and the only thing standing between a curious user
// and these operations is the check in supabase/admin_creator_tools.sql.
import { supabase } from './supabase';

export type AdminCreator = {
  id: string;
  email: string;
  name: string;
  username: string | null;
  /** Recipes drafted for them and not yet published. */
  drafts: number;
};

const MESSAGES: Record<string, string> = {
  not_admin: 'This account does not have the admin role.',
  no_such_account: 'Nobody has signed up with that email yet. Ask them to create an account first.',
  is_admin: 'That account is an admin. Admins already upload; making them a creator would take the admin role away.',
  not_a_creator: 'That account is not a creator yet, so it has no Studio to review a draft in.',
  needs_title: 'The recipe has no title.',
};

const say = (code: unknown, fallback: string) =>
  MESSAGES[String(code)] ?? String(code ?? fallback);

/**
 * Make someone a creator without an application.
 *
 * admin_decide_creator() only ever approves an application that already
 * exists, which is right for a queue and useless for the first few creators —
 * people you approached, who will never see the application screen. This
 * still writes a decided application row, because "who became a creator and
 * why" needs one record rather than two.
 */
export async function makeCreator(
  email: string,
  note?: string,
): Promise<{ ok: true; already?: boolean } | { error: string }> {
  const { data, error } = await supabase.rpc('admin_make_creator', {
    p_email: email.trim(),
    p_note: note?.trim() || null,
  });
  if (error) {
    return {
      error: /admin_make_creator/.test(error.message)
        ? 'admin_creator_tools.sql has not been run yet.'
        : error.message,
    };
  }
  if (!data?.ok) return { error: say(data?.error, 'could-not-promote') };
  return { ok: true, already: !!data.already };
}

export async function listCreators(): Promise<AdminCreator[]> {
  const { data, error } = await supabase.rpc('admin_list_creators');
  if (error || !data?.ok) return [];
  return (data.creators ?? []) as AdminCreator[];
}

/**
 * Hand a creator a recipe to review.
 *
 * It arrives hidden, free and unpriced, and this function takes no argument
 * that could change that. Publishing and pricing go through "Creators can
 * update their own recipes", which is `using (auth.uid() = influencer_id)`
 * and has no admin clause — so the account that prepared the draft is
 * precisely the account that cannot put it in front of anyone.
 */
export async function draftForCreator(
  creatorId: string,
  recipe: Record<string, unknown>,
): Promise<{ id: string } | { error: string }> {
  const { data, error } = await supabase.rpc('admin_draft_for_creator', {
    p_creator: creatorId,
    p_recipe: recipe,
  });
  if (error) {
    return {
      error: /admin_draft_for_creator/.test(error.message)
        ? 'admin_creator_tools.sql has not been run yet.'
        : error.message,
    };
  }
  if (!data?.ok) return { error: say(data?.error, 'could-not-draft') };
  return { id: String(data.id) };
}

// ── Paying creators ────────────────────────────────────────────────────────

export type AdminPayout = {
  id: string;
  creator_id: string;
  creator: string;
  email: string;
  period_start: string;
  period_end: string;
  gross_cents: number;
  platform_fee_cents: number;
  net_cents: number;
  status: 'pending' | 'paid' | 'failed';
  paid_at: string | null;
  paid_method: string | null;
  paid_reference: string | null;
};

export async function listPayouts(status: 'pending' | 'paid' | null = 'pending'): Promise<AdminPayout[]> {
  const { data, error } = await supabase.rpc('admin_payouts', { p_status: status });
  if (error || !data?.ok) return [];
  return (data.payouts ?? []) as AdminPayout[];
}

/**
 * Record that a payout was sent.
 *
 * Close to irreversible by design: run_payouts() refuses to recompute a period
 * already marked paid, because a figure somebody has been paid against must
 * not move underneath them. The reference is required — "paid" with no way to
 * find the transfer again is a claim rather than a record, and the creator is
 * the one being asked to take it on trust.
 */
export async function markPayoutPaid(
  id: string,
  reference: string,
  method?: string,
): Promise<{ ok: true } | { error: string }> {
  const { data, error } = await supabase.rpc('admin_mark_payout_paid', {
    p_id: id,
    p_reference: reference,
    p_method: method ?? null,
  });
  if (error) {
    return {
      error: /admin_mark_payout_paid/.test(error.message)
        ? 'payout_clearing.sql has not been run yet.'
        : error.message,
    };
  }
  if (!data?.ok) {
    const map: Record<string, string> = {
      not_admin: 'This account does not have the admin role.',
      no_such_payout: 'That payout no longer exists.',
      already_paid: 'Someone already marked this one paid.',
      needs_reference: 'Add a reference — a transfer id, a PayPal id, anything that finds it again.',
    };
    return { error: map[String(data?.error)] ?? String(data?.error ?? 'could-not-save') };
  }
  return { ok: true };
}
