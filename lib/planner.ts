// What the weekly planner is allowed to put on your plate.
//
// "Generate" used to deal from data/recipes.ts — the bundled sample catalogue.
// Those recipes are demo content: nobody wrote them for this user, they aren't
// in anyone's cookbook, and half of them can't be opened from anywhere else in
// the app. A plan built from them looks real and isn't.
//
// The pool here is only recipes that actually exist for this user: their own
// favourites, and free recipes published by creators. Paid recipes are left out
// — the planner must never put something behind a paywall on Tuesday.
import { Recipe, DietaryTag } from '../data/recipes';
import { fetchDbRecipes, fetchDbRecipeById } from './recipes';
import type { PlannedMeal } from './mealPlan';
import { supabase } from './supabase';
import { callGateway, isQuotaError } from './aiGateway';
import { asMealSlot, MealSlot, slotOrder } from './mealSlots';

export function filterByDietary(list: Recipe[], tags: DietaryTag[]): Recipe[] {
  if (tags.length === 0) return list;
  return list.filter(r => tags.every(tag => r.dietary.includes(tag)));
}

export function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  // Fisher-Yates. `sort(() => Math.random() - 0.5)` is not a shuffle — it
  // leaves the first items far more likely to stay put, which showed up as the
  // same few meals reappearing every time you hit Generate.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Everything the planner may choose from: the user's favourites plus every free
 * creator recipe. Deduplicated by id, favourites first so a favourited recipe
 * keeps its (possibly richer) saved copy.
 */
export async function buildRecipePool(favorites: Recipe[]): Promise<Recipe[]> {
  const published = await fetchDbRecipes();
  const free = published.filter(r => !r.isPaid && !r.locked);

  const byId = new Map<string, Recipe>();
  for (const r of [...favorites, ...free]) {
    if (!byId.has(r.id)) byId.set(r.id, r);
  }
  return Array.from(byId.values());
}

/**
 * Make sure a planned recipe carries its ingredients.
 *
 * Listings don't return ingredients (the database doesn't grant them — see
 * lock_recipe_content.sql), and a favourite saved from a card carries whatever
 * that card had. A planned meal without ingredients contributes nothing to the
 * shopping list, which is most of the point of planning it.
 */
export async function withIngredients(recipes: Recipe[]): Promise<Recipe[]> {
  return Promise.all(
    recipes.map(async r => {
      if (r.ingredients.length > 0) return r;
      const full = await fetchDbRecipeById(r.id);
      // Keep the original when the fetch fails or comes back locked: a meal
      // with no ingredients still beats dropping it out of the plan silently.
      return full && !full.locked && full.ingredients.length > 0 ? full : r;
    })
  );
}

// ── The AI plan ────────────────────────────────────────────────────────────
//
// "Generate" used to mean shuffle: seven recipes off the top of a shuffled
// pool, one a day, no opinion about any of it. This asks the user what they
// want their week to look like and then builds that.
//
// The model's job is narrow on purpose. It receives a numbered list of
// recipes — assembled here, from this user's own reach — and answers with
// numbers. It cannot write a recipe, cannot reach past the list, and cannot
// put something paid on Tuesday, because nothing paid was ever offered to it.
// A wrong answer is therefore a worse plan, never a broken screen.

/** How many recipes are offered to the model. */
const POOL_LIMIT = 150;

/**
 * What the creators said their recipes are, for the ids given.
 *
 * Its own query, and that is the point. `recipes` has no table-wide select any
 * more, only column grants, and a query naming an ungranted column fails
 * ENTIRELY — it takes every other column down with it. Putting meal_slot into
 * RECIPE_LIST_COLUMNS would mean that the day before the migration runs, every
 * recipe list in the app is empty. (`drafted_by` is asked for separately for
 * exactly this reason.)
 *
 * So: a failure here is not an error, it is an absence. The plan is then built
 * from what the model can tell from a recipe's name, which is what it does for
 * every uncategorised recipe anyway.
 */
export async function fetchMealSlots(ids: string[]): Promise<Record<string, MealSlot>> {
  if (ids.length === 0) return {};
  const { data, error } = await supabase
    .from('recipes')
    .select('id, meal_slot')
    .in('id', ids.slice(0, 400));
  if (error || !Array.isArray(data)) return {};

  const out: Record<string, MealSlot> = {};
  for (const row of data as any[]) {
    const slot = asMealSlot(row?.meal_slot);
    if (slot && row?.id) out[String(row.id)] = slot;
  }
  return out;
}

export type AiPlanResult =
  | { ok: true; meals: PlannedMeal[]; note: string }
  | {
      ok: false;
      error: 'quota' | 'too-few' | 'cookbook-too-small' | 'unreadable' | 'failed';
      /** How many recipes the cookbook actually had, for the message. */
      count?: number;
      detail?: string;
    };

export type AiPlanOptions = {
  days?: number;
  /**
   * Which of the pool's recipes are in the user's own cookbook — their own
   * writing, their imports, and creator recipes they saved.
   *
   * It has to be passed in because it cannot be recovered: buildRecipePool
   * merges the cookbook with the free catalogue and deduplicates by id, and
   * after that a saved creator recipe is indistinguishable from one that
   * merely exists. `source === 'mine'` only catches the user's own writing,
   * not what they saved.
   */
  cookbookIds?: Set<string>;
  /** Ignore the catalogue entirely and plan from the cookbook alone. */
  cookbookOnly?: boolean;
};

/**
 * Build a week from a request in the user's own words.
 *
 * `pool` is whatever buildRecipePool returned — the caller already has it and
 * re-fetching would mean another round trip for a list it is holding.
 */
export async function buildAiPlan(
  pool: Recipe[],
  request: string,
  slots: MealSlot[],
  { days = 7, cookbookIds, cookbookOnly = false }: AiPlanOptions = {},
): Promise<AiPlanResult> {
  if (slots.length === 0) return { ok: false, error: 'too-few' };
  // Two recipes is the floor the gateway enforces; below it there is no
  // choosing to be done and a shuffle would serve better.
  if (pool.length < 2) return { ok: false, error: 'too-few' };

  const isMine = (r: Recipe) => r.source === 'mine' || cookbookIds?.has(r.id) === true;

  // Cookbook first and in full, then the catalogue. Two different jobs: with
  // the switch on it decides what may be chosen at all, with it off it only
  // decides what the model sees first — and under the 150 cap that ordering
  // changes nothing by itself, which is why the prompt is told outright which
  // recipes are the user's.
  const mine = pool.filter(isMine);
  const theirs = cookbookOnly ? [] : shuffled(pool.filter(r => !isMine(r)));

  if (cookbookOnly && mine.length < 2) {
    return { ok: false, error: 'cookbook-too-small', count: mine.length };
  }

  const offered = [...mine, ...theirs].slice(0, POOL_LIMIT);
  const mineIds = new Set(mine.map(r => r.id));

  // Only the creator recipes need asking; a recipe of the user's own came out
  // of my_recipes with every column on it.
  const needSlot = offered.filter(r => r.source !== 'mine' && !r.mealSlot).map(r => r.id);
  const slotById = await fetchMealSlots(needSlot);

  const payload = offered.map(r => ({
    title: r.title,
    // Marked per recipe rather than implied by position: the model is asked to
    // prefer the user's own, and a list order it was never told about is not
    // something it can act on.
    mine: mineIds.has(r.id),
    slot: r.mealSlot ?? slotById[r.id] ?? null,
    tags: r.dietary ?? [],
    minutes: (r.prepTime ?? 0) + (r.cookTime ?? 0),
    calories: r.nutrition?.calories ?? r.calories ?? 0,
    protein: r.nutrition?.protein ?? 0,
    // Load-bearing, and the one thing about this feature that could mislead:
    // every protein figure in the catalogue is a model's guess. The prompt is
    // told, so the plan does not claim more than it knows.
    estimated: r.nutrition?.estimated ?? true,
  }));

  const res = await callGateway<{ meals: { i: number; day: number; slot: string }[]; note?: string }>(
    'meal-plan',
    { request: request.trim(), slots, days, cookbookOnly, pool: payload },
  );

  if (!res.ok) {
    if (isQuotaError(res.error)) return { ok: false, error: 'quota' };
    if (res.error === 'unreadable-plan') return { ok: false, error: 'unreadable' };
    if (res.error === 'pool-too-small') return { ok: false, error: 'too-few' };
    return { ok: false, error: 'failed', detail: res.error };
  }

  const picks = Array.isArray(res.data?.meals) ? res.data.meals : [];
  if (picks.length === 0) return { ok: false, error: 'unreadable' };

  // Ingredients are fetched once per distinct recipe, not once per meal. A
  // week of three meals a day is 21 entries over maybe 15 recipes, and the
  // naive version would have asked the server for the same ingredient list
  // four times — and a shopping list is most of what a plan is for.
  const chosen = new Map<string, Recipe>();
  for (const p of picks) {
    const r = offered[p.i];
    if (r && !chosen.has(r.id)) chosen.set(r.id, r);
  }
  const filled = await withIngredients(Array.from(chosen.values()));
  const byId = new Map(filled.map(r => [r.id, r]));

  const stamp = Date.now();
  const meals: PlannedMeal[] = [];
  picks.forEach((p, n) => {
    const base = offered[p.i];
    if (!base) return;
    const slot = asMealSlot(p.slot);
    meals.push({
      id: `ai${n}-${stamp}`,
      recipe: byId.get(base.id) ?? base,
      day: p.day,
      slot,
    });
  });

  // The board reads the array in order within a day; sorting here is what
  // makes breakfast appear above dinner rather than wherever the model
  // happened to list it.
  meals.sort((a, b) => (a.day ?? 0) - (b.day ?? 0) || slotOrder(a.slot) - slotOrder(b.slot));

  if (meals.length === 0) return { ok: false, error: 'unreadable' };
  return { ok: true, meals, note: String(res.data?.note ?? '').trim() };
}
