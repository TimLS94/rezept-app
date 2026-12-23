// How often a recipe was cooked, liked, favourited and saved.
//
// Every one of those tables has per-user RLS, so the counting happens in a
// SECURITY DEFINER function: it may count, the caller may not read the rows.
// Only sums come back, never who.
//
// `cooked` counts cookings; the other three count people. Cooking the same
// dish a fourth time is a fourth cooking and the number should say so (see
// engagement_counts_total.sql), while "favourited twice" is not a quantity
// that exists.
//
// `liked` and `favorited` are different acts and only recently different
// numbers: until supabase/recipe_likes.sql the creator page printed the
// favourite count under the word "likes". `favorited` is still returned and
// is still the user's own private shelf — it is simply no longer published.
import { supabase } from './supabase';

export type Engagement = { cooked: number; liked: number; favorited: number; saved: number };

export const EMPTY_ENGAGEMENT: Engagement = { cooked: 0, liked: 0, favorited: 0, saved: 0 };

/**
 * Fill in whatever the database did not send.
 *
 * `liked` arrives only once supabase/recipe_likes.sql has run. Without this a
 * bundle that is out ahead of the migration renders `undefined` likes, which
 * React prints as nothing and the count logic reads as NaN.
 */
function withDefaults(raw: any): Engagement {
  return {
    cooked: Number(raw?.cooked) || 0,
    liked: Number(raw?.liked) || 0,
    favorited: Number(raw?.favorited) || 0,
    saved: Number(raw?.saved) || 0,
  };
}

export type CreatorEngagement = {
  totals: Engagement;
  perRecipe: Record<string, Engagement>;
};

/** One recipe. */
export async function fetchRecipeEngagement(recipeId: string): Promise<Engagement> {
  const { data, error } = await supabase.rpc('recipe_engagement', { p_recipe_id: recipeId });
  if (error || !data) return EMPTY_ENGAGEMENT;
  return withDefaults(data);
}

/**
 * Every recipe of one creator, plus the totals, in a single call.
 *
 * The studio shows a number on each card; asking per card would be one round
 * trip per tile, and the catalogue is meant to reach two hundred of them.
 */
export async function fetchCreatorEngagement(creatorId: string): Promise<CreatorEngagement> {
  const { data, error } = await supabase.rpc('creator_engagement', { p_creator_id: creatorId });
  if (error || !data) return { totals: EMPTY_ENGAGEMENT, perRecipe: {} };
  const raw = data as any;
  return {
    totals: withDefaults(raw?.totals),
    perRecipe: Object.fromEntries(
      Object.entries(raw?.perRecipe ?? {}).map(([id, e]) => [id, withDefaults(e)]),
    ),
  };
}

/**
 * A count worth showing, or nothing.
 *
 * Zero is left off rather than printed. "0 cooked" under a recipe somebody
 * spent an evening writing reads as a verdict, when it only means the app is
 * new and nobody has arrived yet — and it is the one number a creator will
 * look at first.
 */
export function countLabel(n: number, one: string, many: string): string | null {
  if (!n) return null;
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * 1200 becomes 1.2k.
 *
 * Four digits in a stat column push the label out of line with its neighbours,
 * and nobody acts on the last two: the difference between 1,203 and 1,247 cooks
 * is not one anybody reads.
 */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)}k`;
}

/**
 * How often every recipe has been cooked, as one call.
 *
 * The card lists — Discover, Search, Home — show the number on each tile, and
 * asking per tile would be one round trip per search result. Cached briefly:
 * the figure does not change between two taps, and these screens reload on
 * every focus.
 */
let cookCache: { at: number; data: Record<string, number> } | null = null;
const COOK_CACHE_MS = 60_000;

export async function fetchCookCounts(): Promise<Record<string, number>> {
  if (cookCache && Date.now() - cookCache.at < COOK_CACHE_MS) return cookCache.data;
  const { data, error } = await supabase.rpc('cook_counts');
  // An older database without the function should show no numbers, not break
  // the screen that asked.
  if (error || !data) return cookCache?.data ?? {};
  cookCache = { at: Date.now(), data: data as Record<string, number> };
  return cookCache.data;
}

/** After cooking something, so the tile does not keep the old number. */
export function invalidateCookCounts() {
  cookCache = null;
}
