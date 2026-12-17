import { supabase, getCurrentUser } from './supabase';
import { RECIPES, Recipe, Ingredient, DietaryTag } from '../data/recipes';
import { asMealSlot, MealSlot } from './mealSlots';

// Empty, not a stock photograph. This handed back a picture of one particular
// smiling stranger for every creator who had not uploaded one, and it was then
// rendered as that creator's face. What "no picture" looks like is a decision
// for the component: components/Avatar draws an initial.
const DEFAULT_AVATAR = '';

// Map a Supabase `recipes` row into the app's Recipe shape.
export function mapDbRecipe(row: any): Recipe {
  // Handle joined profile data if available
  const profile = row.profiles || {};
  
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    image: row.image_url || '',
    prepTime: row.prep_time || 0,
    cookTime: row.cook_time || 0,
    servings: row.servings || 4,
    calories: row.calories || 0,
    cost: row.cost != null ? Number(row.cost) : 0,
    difficulty: row.difficulty || 'Easy',
    categories: [],
    dietary: (row.tags || []) as DietaryTag[],
    kidApproved: row.kid_approved || false,
    influencer: {
      id: row.influencer_id || profile.id || '',
      name: profile.full_name || row.influencer_name || 'Creator',
      handle: profile.username ? `@${profile.username}` : (row.influencer_handle || '@creator'),
      avatar: profile.avatar_url || row.influencer_avatar || DEFAULT_AVATAR,
    },
    ingredients: Array.isArray(row.ingredients) ? row.ingredients : [],
    // Instructions may be plain strings (legacy) or { text, image } objects.
    steps: (Array.isArray(row.instructions) ? row.instructions : []).map((s: any) =>
      typeof s === 'string' ? s : (s?.text ?? '')
    ),
    stepImages: (Array.isArray(row.instructions) ? row.instructions : []).map((s: any) =>
      typeof s === 'string' ? null : (s?.image ?? null)
    ),
    stepTimers: (Array.isArray(row.instructions) ? row.instructions : []).map((s: any) =>
      typeof s === 'string' ? null : (s?.timer ?? null)
    ),
    nutrition: row.nutrition ?? undefined,
    cuisines: Array.isArray(row.cuisines) ? row.cuisines
      : row.cuisine ? [row.cuisine] : [],
    equipment: Array.isArray(row.equipment) ? row.equipment : [],
    // Only the paths that read a whole row carry this — get_recipe_full,
    // get_recipe_for_edit, cookable_recipes. RECIPE_LIST_COLUMNS deliberately
    // does not name meal_slot (see supabase/recipe_meal_slot.sql), so a
    // listing leaves it undefined and the planner asks for it separately.
    mealSlot: asMealSlot(row.meal_slot),
    isPaid: row.is_paid ?? false,
    // Defaults to true so a row from before the column existed, or one read
    // through a path that does not select it, is treated as published.
    isActive: row.is_active ?? true,
    // Real counts (survive premium stripping) + server lock flag for the teaser.
    ingredientsCount: row.ingredients_count ?? (Array.isArray(row.ingredients) ? row.ingredients.length : 0),
    stepsCount: row.steps_count ?? (Array.isArray(row.instructions) ? row.instructions.length : 0),
    locked: row.locked ?? false,
    // Two names for one column: the list query selects price_cents, while
    // get_recipe_full aliases it to unlock_price_cents. Reading only the
    // alias meant every list view — the Studio included — believed no recipe
    // had a price, which is why the Studio could mark one paid without
    // noticing there was nothing to charge.
    unlockPriceCents: row.unlock_price_cents ?? row.price_cents ?? null,
    creatorSubPriceCents: row.creator_subscription_price_cents ?? null,
  };
}

// Everything a listing may read. `ingredients` and `instructions` are absent on
// purpose — the database no longer grants them (supabase/lock_recipe_content.sql),
// because a plain select on them bypassed the paywall entirely. Full content
// comes from get_recipe_full (paywalled) or get_recipe_for_edit (owner only).
export const RECIPE_LIST_COLUMNS =
  'id, title, description, image_url, prep_time, cook_time, servings, calories, cost, ' +
  'difficulty, tags, kid_approved, is_paid, price_cents, nutrition, cuisine, cuisines, equipment, ' +
  'influencer_id, influencer_name, ' +
  'influencer_handle, influencer_avatar, created_at, ingredients_count, steps_count, is_active';

// Shared in-memory cache so Discover/Search/Home don't re-hit the network on
// every mount. Short TTL; invalidated when a recipe is created/changed.
let recipeCache: { data: Recipe[]; at: number } | null = null;
const RECIPE_CACHE_TTL = 60_000; // 1 minute

export function invalidateRecipeCache() {
  recipeCache = null;
}

// Uploaded recipes from Supabase. Returns [] on error so callers degrade to the
// local seed catalogue rather than breaking. Pass force to bypass the cache.
export async function fetchDbRecipes(force = false): Promise<Recipe[]> {
  if (!force && recipeCache && Date.now() - recipeCache.at < RECIPE_CACHE_TTL) {
    return recipeCache.data;
  }
  const { data, error } = await supabase
    .from('recipes')
    .select(`${RECIPE_LIST_COLUMNS}, profiles:influencer_id(id, full_name, username, avatar_url)`)
    // The policy already hides other people's inactive recipes. This hides
    // your own as well, so Discover is the catalogue rather than a mirror of
    // what you happen to have published.
    .eq('is_active', true)
    .order('created_at', { ascending: false });
  if (error || !data) return recipeCache?.data ?? [];
  // Only surface uploads that actually carry ingredients (skips bare seed rows).
  // Uses the server-side count now that the array itself isn't readable here.
  const mapped = data.map(mapDbRecipe).filter(r => (r.ingredientsCount ?? 0) > 0);
  recipeCache = { data: mapped, at: Date.now() };
  return mapped;
}

// "Recipe of the week": the recipe favorited most often across ALL users in the
// last 7 days. Uses a SECURITY DEFINER RPC so it can aggregate everyone's
// favorites without exposing individual rows (favorite_recipes is per-user RLS).
// Returns null if nobody favorited anything this week (caller falls back).
export async function fetchRecipeOfTheWeek(): Promise<Recipe | null> {
  const { data, error } = await supabase.rpc('recipe_of_the_week');
  if (error || !data) return null;

  // Current function resolves the live row server-side and returns
  // { live, snapshot } — one round trip, already premium-gated.
  if ('live' in data || 'snapshot' in data) {
    if (data.live) return mapDbRecipe(data.live);
    return (data.snapshot as Recipe) ?? null;
  }

  // Older deployed function returns the bare favorite snapshot, whose image can
  // be stale/mismatched — costs a second round trip to refresh. Drops away once
  // run_now.sql has been applied.
  const stored = data as Recipe;
  if (stored?.id) {
    const fresh = await fetchDbRecipeById(stored.id).catch(() => undefined);
    if (fresh) return fresh;
  }
  return stored;
}

// Uploaded recipes first (newest, so they can trend), then the local seed set.
export async function fetchAllRecipes(): Promise<Recipe[]> {
  const db = await fetchDbRecipes();
  return [...db, ...RECIPES];
}

// Recipes with their full ingredient lists — needed by anything that reasons
// about ingredients rather than just displaying a card (the fridge scan).
// fetchDbRecipes can't be used for that any more: it reads listing columns, so
// every DB recipe would arrive with an empty ingredient list and silently drop
// out of the matching. The RPC returns only what the caller may actually see.
export async function fetchCookableRecipes(): Promise<Recipe[]> {
  const { data, error } = await supabase.rpc('cookable_recipes');
  const db = (!error && Array.isArray(data)) ? (data as any[]).map(mapDbRecipe) : [];
  return [...db, ...RECIPES];
}

// Look up a single uploaded recipe by its uuid (used when it's not in the
// local catalogue).
export async function fetchDbRecipeById(id: string): Promise<Recipe | undefined> {
  // Server-side gate: premium ingredients/steps are stripped for unentitled
  // users (returns a teaser instead).
  const { data, error } = await supabase.rpc('get_recipe_full', { p_recipe_id: id });
  if (!error && data) return mapDbRecipe(data);

  // Fallback for when the RPC is unavailable. It used to select('*'), which
  // meant any error on the gate handed back the FULL paid recipe — the gate
  // failed open. Listing columns only, and anything paid is treated as locked,
  // so a failure can never be more permissive than success.
  const { data: row } = await supabase
    .from('recipes')
    .select(`${RECIPE_LIST_COLUMNS}, profiles:influencer_id(id, full_name, username, avatar_url)`)
    .eq('id', id)
    .single();
  if (!row) return undefined;
  return mapDbRecipe({ ...row, locked: !!(row as any).is_paid });
}

// A creator recipe the signed-in user owns. `available: false` means the
// creator has deleted the original and this is the snapshot taken at purchase —
// still fully readable and cookable, which is the whole point of keeping it.
export type PurchasedRecipe = Recipe & { available: boolean; purchasedAt?: string };

// Everything the user has bought, for the "From creators" tab of the cookbook.
// Returns [] rather than throwing when my_purchased_recipes() isn't there yet
// (supabase/purchases_survive_deletion.sql not run): an empty tab is a far
// better failure than a screen that errors out.
export async function fetchPurchasedRecipes(): Promise<PurchasedRecipe[]> {
  const { data, error } = await supabase.rpc('my_purchased_recipes');
  if (error || !Array.isArray(data)) return [];
  return data.map((row: any) => ({
    ...mapDbRecipe(row),
    // Owned by definition — the paywall gate must never re-lock a purchase.
    locked: false,
    available: row.available !== false,
    purchasedAt: row.purchased_at,
  }));
}

// A creator recipe sitting in the user's cookbook, however it got there.
// `purchased` separates the two claims: bought (permanent, not removable) from
// saved for free (a pointer, removable, and gone if the creator unpublishes).
export type CookbookCreatorRecipe = PurchasedRecipe & { purchased: boolean };

// The whole "From creators" tab: purchases and free saves in one list.
// Degrades to purchases alone when my_cookbook_creator_recipes() isn't there
// yet (supabase/cookbook_saves.sql not run), so the tab keeps working on a
// database that only has the older function.
export async function fetchCookbookCreatorRecipes(): Promise<CookbookCreatorRecipe[]> {
  const { data, error } = await supabase.rpc('my_cookbook_creator_recipes');
  if (error || !Array.isArray(data)) {
    return (await fetchPurchasedRecipes()).map(r => ({ ...r, purchased: true }));
  }
  return data.map((row: any) => ({
    ...mapDbRecipe(row),
    // Take the server's word for it. This used to be a hard `false` — written
    // for purchases, where it is true that the gate must never re-lock
    // something already paid for. Applied to every row it also unlocked free
    // saves, so a recipe its creator had since made paid came back readable no
    // matter what the server said about it.
    locked: row.locked === true,
    available: row.available !== false,
    purchased: row.purchased === true,
    purchasedAt: row.saved_at,
  }));
}

// Keep a free creator recipe in the cookbook. The server re-checks entitlement,
// so this can't be used to shelve a paid recipe.
export async function saveRecipeToCookbook(recipeId: string): Promise<{ ok: true } | { error: string }> {
  const { data, error } = await supabase.rpc('save_recipe_to_cookbook', { p_recipe_id: recipeId });
  if (error) return { error: error.message };
  if (!data?.ok) return { error: data?.error || 'save-failed' };
  return { ok: true };
}

// Only ever removes a free save — purchases live in a different table and are
// untouched by this, which is what makes "what you bought stays yours" true.
export async function removeRecipeFromCookbook(recipeId: string): Promise<{ ok: true } | { error: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: 'not-authenticated' };
  const { error } = await supabase
    .from('cookbook_saves')
    .delete()
    .eq('user_id', user.id)
    .eq('recipe_id', recipeId);
  if (error) return { error: error.message };
  return { ok: true };
}

// ── Cookbook Edits ─────────────────────────────────────────────────────────
// Save local edits to a creator recipe in the cookbook
export type CookbookEdits = {
  cost?: number;
  nutrition?: Recipe['nutrition'];
  title?: string;
  description?: string;
  prepTime?: number;
  cookTime?: number;
  servings?: number;
  calories?: number;
  difficulty?: Recipe['difficulty'];
  dietary?: DietaryTag[];
  ingredients?: Ingredient[];
  steps?: string[];
};

export async function saveCookbookEdits(
  recipeId: string,
  edits: CookbookEdits
): Promise<{ ok: true } | { error: string }> {
  const { data, error } = await supabase.rpc('save_cookbook_edits', {
    p_recipe_id: recipeId,
    p_edits: edits,
  });
  if (error) return { error: error.message };
  if (!data?.ok) return { error: data?.error || 'save-failed' };
  return { ok: true };
}

export async function getCookbookEdits(recipeId: string): Promise<CookbookEdits> {
  const { data } = await supabase.rpc('get_cookbook_edits', { p_recipe_id: recipeId });
  return (data as CookbookEdits) || {};
}

// Apply edits to a recipe, returning a merged version
export function applyEdits(recipe: Recipe, edits: CookbookEdits): Recipe {
  return {
    ...recipe,
    title: edits.title ?? recipe.title,
    description: edits.description ?? recipe.description,
    prepTime: edits.prepTime ?? recipe.prepTime,
    cookTime: edits.cookTime ?? recipe.cookTime,
    servings: edits.servings ?? recipe.servings,
    calories: edits.calories ?? recipe.calories,
    // Nutrition and cost were saved but never merged back, so the numbers
    // reappeared on screen only until the next read of the recipe.
    nutrition: edits.nutrition ?? recipe.nutrition,
    cost: edits.cost ?? recipe.cost,
    difficulty: edits.difficulty ?? recipe.difficulty,
    dietary: edits.dietary ?? recipe.dietary,
    ingredients: edits.ingredients ?? recipe.ingredients,
    steps: edits.steps ?? recipe.steps,
  };
}

export async function fetchRecipesByCreator(creatorId: string): Promise<Recipe[]> {
  const { data, error } = await supabase
    .from('recipes')
    .select(RECIPE_LIST_COLUMNS)
    .eq('influencer_id', creatorId)
    .order('created_at', { ascending: false });
  if (error || !data) return [];
  return data.map(mapDbRecipe);
}

export type NewRecipeInput = {
  title: string;
  description: string;
  image: string;
  prepTime: number;
  cookTime: number;
  servings: number;
  calories: number;
  cost: number;
  difficulty: Recipe['difficulty'];
  dietary: DietaryTag[];
  ingredients: Ingredient[];
  steps: string[];
  stepImages?: (string | null)[]; // index-aligned with steps
  stepTimers?: (number | null)[]; // seconds, index-aligned
  /** Per-serving figures. Absent until now, so a creator upload could not carry
   *  macros at all — the field existed on the edit path and nowhere else. */
  nutrition?: Recipe['nutrition'];
  cuisines?: string[];
  equipment?: string[];
  /** Which meal of the day, when the author says. Optional: the planner infers
   *  one otherwise, and demanding it would have meant nobody could publish
   *  until they had an opinion about it. */
  mealSlot?: MealSlot;
  isPaid?: boolean;
};

type CreateResult = { id: string } | { error: string };

/**
 * Insert a new recipe authored by the signed-in user — or, with `forCreator`,
 * prepare one for someone else to review.
 *
 * The two paths are genuinely different operations and only share a shape.
 * The ordinary one inserts directly and the row is live the moment it lands.
 * The other goes through admin_draft_for_creator(), which the insert policy
 * makes necessary (it demands influencer_id = auth.uid(), so an admin cannot
 * create a recipe owned by anyone else) and which forces the result hidden,
 * free and unpriced. Nothing on this side decides that: the function takes no
 * argument that could change it.
 */
export async function createRecipe(
  input: NewRecipeInput,
  forCreator?: string,
): Promise<CreateResult> {
  const user = await getCurrentUser();
  if (!user) return { error: 'not-authenticated' };

  const instructions = input.steps.map((text, i) => {
    const image = input.stepImages?.[i] ?? null;
    const timer = input.stepTimers?.[i] ?? null;
    return image || timer ? { text, ...(image ? { image } : {}), ...(timer ? { timer } : {}) } : text;
  });

  if (forCreator) {
    const { draftForCreator } = await import('./adminCreators');
    const res = await draftForCreator(forCreator, {
      title: input.title,
      description: input.description,
      image_url: input.image,
      prep_time: input.prepTime,
      cook_time: input.cookTime,
      servings: input.servings,
      calories: input.calories,
      cost: input.cost,
      difficulty: input.difficulty,
      tags: input.dietary,
      ingredients: input.ingredients,
      instructions,
      nutrition: input.nutrition,
      cuisines: input.cuisines,
      equipment: input.equipment,
      meal_slot: input.mealSlot,
      // isPaid is deliberately not passed. A draft arrives free and the
      // creator decides what it costs — sending it would be ignored anyway,
      // which is worse than not sending it, because it would read here as
      // though the caller had a say.
    });
    if ('error' in res) return { error: res.error };
    // Nothing to invalidate: a draft is invisible to every list this cache
    // feeds, including the creator's own Discover.
    return { id: res.id };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, username, avatar_url')
    .eq('id', user.id)
    .single();

  const handleBase =
    profile?.username || user.email?.split('@')[0] || 'creator';

  const { data, error } = await supabase
    .from('recipes')
    .insert({
      title: input.title,
      description: input.description,
      image_url: input.image,
      prep_time: input.prepTime,
      cook_time: input.cookTime,
      servings: input.servings,
      calories: input.calories,
      cost: input.cost,
      difficulty: input.difficulty,
      kid_approved: false,
      tags: input.dietary,
      ingredients: input.ingredients,
      // Stored as { text, image?, timer? } when a step has media or a timer,
      // else a plain string (keeps legacy recipes + seed catalogue working).
      // Built above, so both paths write the same shape.
      instructions,
      // Undefined rather than null when absent, so the column keeps its
      // default instead of being actively written empty.
      nutrition: input.nutrition ?? undefined,
      cuisines: input.cuisines?.length ? input.cuisines : undefined,
      equipment: input.equipment?.length ? input.equipment : undefined,
      meal_slot: input.mealSlot ?? undefined,
      is_paid: input.isPaid ?? false,
      influencer_id: user.id,
      influencer_name: profile?.full_name || 'Creator',
      influencer_handle: `@${handleBase}`,
      influencer_avatar: profile?.avatar_url || DEFAULT_AVATAR,
    })
    // Only the id: a bare .select() means "*", which now hits the revoked
    // ingredients/instructions columns and would fail every creation.
    .select('id')
    .single();

  if (error || !data) return { error: error?.message || 'insert-failed' };

  invalidateRecipeCache(); // new recipe should appear immediately in Discover/Search
  // Note: uploading no longer promotes a user to 'creator'. The creator role is
  // assigned deliberately (by an admin), so uploads stay gated to real creators.
  return { id: data.id };
}

// Toggle a recipe's paywall flag. RLS ("Creators can update their own recipes")
// restricts this to the recipe's author.
/**
 * Take a recipe out of the catalogue, or put it back.
 *
 * Deliberately not a delete. The reasons people want a recipe gone are mostly
 * temporary — a dead image, a draft published early, a rights question being
 * settled — and deleting loses the work along with the problem.
 *
 * Anyone who bought it keeps it: paid content is served by get_recipe_full(),
 * which does not consult the catalogue policy.
 */
export async function setRecipeActive(
  id: string,
  active: boolean
): Promise<{ ok: true } | { error: string }> {
  const { error } = await supabase.from('recipes').update({ is_active: active }).eq('id', id);
  if (error) return { error: error.message };
  invalidateRecipeCache();
  return { ok: true };
}

/**
 * Put a recipe behind the paywall, or take it out.
 *
 * Turning it on requires a price, because the two were separate writes and
 * nothing joined them: the Studio's lock toggled is_paid and never looked at
 * price_cents, so a recipe could be locked with nothing to charge for it. It
 * then showed as premium with no way to buy it — which is a broken product
 * and, when App Review meets it, a 2.1(b) rejection.
 *
 * priceCents falls back to the creator's default. With neither, this refuses
 * rather than creating the state again.
 */
export async function setRecipePaid(
  id: string,
  isPaid: boolean,
  priceCents?: number | null,
): Promise<{ ok: true } | { error: string }> {
  const patch: Record<string, unknown> = { is_paid: isPaid };
  if (isPaid) {
    if (priceCents == null) {
      return { error: 'Set a price for this recipe first — Prices & memberships.' };
    }
    patch.price_cents = priceCents;
  }
  const { error } = await supabase.from('recipes').update(patch).eq('id', id);
  if (error) return { error: error.message };
  invalidateRecipeCache();
  return { ok: true };
}

/**
 * Which of a creator's recipes were prepared for them by somebody else.
 *
 * Asked as its own query rather than added to RECIPE_LIST_COLUMNS, and that
 * is the whole point. select on recipes was revoked wholesale and is granted
 * column by column since, and a query naming an ungranted column fails
 * ENTIRELY — it takes every other column with it. Putting drafted_by in the
 * shared column list would blank every recipe list in the app on any database
 * where admin_creator_tools.sql has not been run yet, which is every database
 * until somebody runs it.
 *
 * On its own it fails on its own: no badges in the Studio, and nothing else
 * notices. That is the difference between shipping this before the migration
 * and shipping a dark catalogue.
 */
export async function fetchDraftedFor(creatorId: string): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('recipes')
    .select('id, drafted_by')
    .eq('influencer_id', creatorId)
    .not('drafted_by', 'is', null);
  if (error || !data) return new Set();
  return new Set((data as any[]).map(r => String(r.id)));
}
