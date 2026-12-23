// Liking a creator's recipe.
//
// Separate from favourites on purpose, and the distinction is the whole point
// of the file. A favourite is private: your own list, your own collections, a
// jsonb snapshot so it outlives its author. A like is public: it says nothing
// about what you plan to cook and everything about whose work you rate, and it
// is the number that appears on a creator's page.
//
// Until now there was only the first one, counted and printed as the second.
// See supabase/recipe_likes.sql.
//
// Only creator recipes can be liked — the table's foreign key says so. Liking
// your own cookbook entry would be liking a note you wrote yourself.
import { supabase, getCurrentUser } from './supabase';

// The ids the signed-in user has liked, loaded once and kept in step by the
// toggle. A screen asks "did I like this" on every render, and a round trip per
// render is not a thing a heart can afford.
let liked: Set<string> | null = null;
let loading: Promise<Set<string>> | null = null;

/** Everything this user has liked. Cached; pass force after a sign-in. */
export async function loadMyLikes(force = false): Promise<Set<string>> {
  if (!force && liked) return liked;
  if (!force && loading) return loading;

  loading = (async () => {
    const user = await getCurrentUser();
    if (!user) return (liked = new Set());
    const { data, error } = await supabase
      .from('recipe_likes')
      .select('recipe_id')
      .eq('user_id', user.id);
    // An empty set on failure, not a thrown error: the worst case is a heart
    // that draws hollow until the next load, and the screen still works.
    liked = new Set((error || !data ? [] : data).map((r: any) => String(r.recipe_id)));
    return liked;
  })();

  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** Synchronous, for render. Call loadMyLikes first; unknown reads as not liked. */
export function hasLiked(recipeId: string): boolean {
  return liked?.has(recipeId) === true;
}

/** Drop the cache — on sign-out, and on sign-in as somebody else. */
export function invalidateMyLikes() {
  liked = null;
  loading = null;
}

export type LikeResult =
  | { ok: true; liked: boolean }
  | { ok: false; error: 'not-authenticated' | 'failed' };

/**
 * Like, or take the like back.
 *
 * `next` is what the caller already drew. The screen flips the heart the
 * instant it is tapped and tells us afterwards — a heart that waits for a
 * round trip feels broken, and the only honest recovery from a failed write is
 * to flip it back, which the caller does with the result.
 */
export async function toggleLike(recipeId: string, next: boolean): Promise<LikeResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: 'not-authenticated' };

  if (next) {
    // ignoreDuplicates, so a second like is ON CONFLICT DO NOTHING and a
    // double tap cannot inflate anybody's count. Not a plain upsert: that is
    // ON CONFLICT DO UPDATE and would need an UPDATE grant and an UPDATE
    // policy on a table where updating a row means nothing — the only two
    // things you can do to a like are make it and take it back.
    const { error } = await supabase
      .from('recipe_likes')
      .upsert(
        { user_id: user.id, recipe_id: recipeId },
        { onConflict: 'user_id,recipe_id', ignoreDuplicates: true },
      );
    if (error) return { ok: false, error: 'failed' };
    liked?.add(recipeId);
  } else {
    const { error } = await supabase
      .from('recipe_likes')
      .delete()
      .eq('user_id', user.id)
      .eq('recipe_id', recipeId);
    if (error) return { ok: false, error: 'failed' };
    liked?.delete(recipeId);
  }
  return { ok: true, liked: next };
}
