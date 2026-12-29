// AI integration for recipe extraction from social media
// Supports: Google Gemini (free), Groq (free), OpenAI (paid)
// Priority: Gemini → Groq → OpenAI

import { callGateway, isQuotaError, isCancelled, QUOTA_MESSAGE, type GeminiReply } from './aiGateway';


export type ExtractedRecipe = {
  title: string;
  description: string;
  prepTime: number;
  cookTime: number;
  servings: number;
  calories: number;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  dietary: string[];
  ingredients: {
    name: string;
    amount: number;
    unit: string;
    category: 'produce' | 'meat' | 'dairy' | 'pantry' | 'bakery' | 'frozen' | 'other';
  }[];
  steps: string[];
  /** Seconds per step, index-aligned with `steps`; null where a timer would
   *  not help. A separate array rather than turning `steps` into objects:
   *  the gateway answers every build at once, and older bundles in TestFlight
   *  parse `steps` as plain strings. A new sibling field they never read is
   *  harmless; a changed shape would break all of them at once. */
  stepTimers?: (number | null)[];
  /** Where the dish is from, when the source says so. The model is told not
   *  to infer one from a single ingredient: soy sauce does not make a dish
   *  Japanese, and a wrong label is worse than none. */
  cuisines?: string[] | null;
  /** Only what the recipe cannot be made without and a kitchen does not
   *  simply have. Pans and pots would be noise. */
  equipment?: string[];
  /** Which meal of the day, when the source makes it clear. Null when it does
   *  not: a dish that works at lunch and at dinner should not be pinned to one
   *  of them by a guess, and the weekly planner infers an uncategorised recipe
   *  from its name anyway. */
  mealSlot?: string | null;
  /** All four figures, filled by `parseRecipeJson` from the extraction and
   *  always flagged `estimated`.
   *
   *  The extraction used to return calories and nothing else, so the review
   *  step opened with one number filled and the three macros on zero. That
   *  reads as "this dish has no protein", and tapping Estimate then changed
   *  the calorie figure too — 220 became 274 — which makes the first number
   *  look like it was never real. It was not: the prompt asked for a guess
   *  from the dish's name. Worse, nothing carried the `estimated` flag, so a
   *  recipe saved without tapping Estimate went out with a model's guess
   *  printed as a measurement, on a public creator profile. Four figures now
   *  arrive together, derived from the ingredients, and they say what they
   *  are. */
  nutrition?: { calories?: number; protein?: number; carbs?: number; fat?: number;
                estimated?: boolean; estimated_at?: string };
  /** Total ingredient cost, if the person reviewing the import fills one in.
   *  The model is never asked to guess a price — it cannot know what things
   *  cost where you shop, and a made-up figure would end up on the card as a
   *  fact. */
  cost?: number;
};

export type ExtractionResult =
  | { success: true; recipe: ExtractedRecipe }
  | { success: false; error: string };


// Parse JSON from AI response (handles markdown code blocks).
//
// Returns null instead of throwing. A model that answers with an apology, a
// half-finished object or nothing at all is an ordinary outcome, not an
// exception — and this threw straight through three call sites into a screen
// with no try/catch anywhere, which left the import spinning forever. An
// unparseable answer means the same as an empty recipe, and is handled the
// same way.
function parseRecipeJson(text: string): ExtractedRecipe | null {
  let jsonStr = text ?? '';
  const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch) {
    jsonStr = jsonMatch[1];
  }
  // Some answers wrap the object in a sentence. Take the outermost braces.
  const start = jsonStr.indexOf('{');
  const end = jsonStr.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  try {
    const raw = JSON.parse(jsonStr.slice(start, end + 1)) as Record<string, unknown>;
    return withNutrition(raw);
  } catch {
    console.warn('Recipe JSON did not parse:', jsonStr.slice(0, 200));
    return null;
  }
}

/**
 * Move the extraction's four nutrition figures into `nutrition`, flagged.
 *
 * Two rules, and they are the whole point:
 *
 *  - All four or none. A half-filled block — calories with the macros on
 *    zero — is the state that made the review screen look broken and made
 *    the Estimate button look like it was changing facts.
 *  - Flagged, always. The model derived these; nobody measured them. The flag
 *    is what stops `caloriesLabel` printing "220 cal" as though it were read
 *    off a label, and it clears itself the moment a person edits a field.
 *
 * Read from the top level, with a nested `nutrition` object accepted too:
 * the prompt asks for siblings, but a model that nests them anyway should not
 * cost the person their figures.
 */
function withNutrition(raw: Record<string, unknown>): ExtractedRecipe {
  const nested = (raw.nutrition ?? {}) as Record<string, unknown>;
  const int = (key: string) => {
    const v = nested[key] ?? raw[key];
    // Not `Number(v)` straight off: Number(null), Number([]) and Number(false)
    // are all 0, so a model answering {"calories": null, "protein": null} would
    // have produced a complete, flagged 0/0/0/0 block — a recipe claiming to
    // have no calories, which is worse than the half-filled state this exists
    // to end. Only a number or a numeric string counts.
    if (typeof v !== 'number' && typeof v !== 'string') return undefined;
    if (typeof v === 'string' && !v.trim()) return undefined;
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const calories = int('calories');
  const protein = int('protein');
  const carbs = int('carbs');
  const fat = int('fat');

  const recipe = raw as unknown as ExtractedRecipe;
  // The siblings have done their job; leaving them on the object invites a
  // later save to pass one through unflagged.
  delete (recipe as Record<string, unknown>).protein;
  delete (recipe as Record<string, unknown>).carbs;
  delete (recipe as Record<string, unknown>).fat;

  // Calories alone is the old shape and the broken one. Require a macro with
  // it, or treat the whole block as absent and let the person estimate.
  // Zero calories counts as absent too: no serving of food has none, so a 0
  // there is the model failing, not an answer.
  if (!calories || (protein == null && carbs == null && fat == null)) {
    recipe.calories = 0;
    recipe.nutrition = undefined;
    return recipe;
  }

  recipe.calories = calories;
  recipe.nutrition = {
    calories,
    protein,
    carbs,
    fat,
    estimated: true,
    estimated_at: new Date().toISOString(),
  };
  return recipe;
}

// When the model gets no usable content it politely returns an empty template
// (e.g. title "No Recipe Provided", 0 ingredients, 0 steps). That must count as
// a FAILURE, not a successful extraction — otherwise we save blank recipes.
function isEmptyRecipe(recipe: ExtractedRecipe | undefined | null): boolean {
  if (!recipe) return true;   // also covers "the answer would not parse"
  const noIngredients = !Array.isArray(recipe.ingredients) || recipe.ingredients.length === 0;
  const noSteps = !Array.isArray(recipe.steps) || recipe.steps.length === 0;
  return noIngredients && noSteps;
}

// Says only what was actually checked. The old wording claimed "the caption
// was empty and the video had nothing readable" from a code path that had
// looked at neither — it saw one model answer come back blank. Telling
// someone their caption is empty while they are looking at a caption full of
// ingredients is how a working feature loses its credibility.
const NO_RECIPE_ERROR =
  "The model could not find a recipe in what it was given. A screenshot of the recipe works well — pick Gallery or Camera above.";

// Google Gemini (FREE - 15 RPM)

// Groq with Llama 3 (FREE - 30 RPM)

// OpenAI GPT-4o (PAID - best quality)

// Text in, structured recipe out. The provider chain (Gemini, then Groq) now
// runs inside the gateway — the phone holds no keys, so it cannot choose a
// provider and does not need to know which one answered.
/**
 * What to tell someone when the gateway did not answer.
 *
 * Every failure used to come out as "All AI providers failed (rate limit or
 * network)". A timeout is not a rate limit, and the difference matters: one
 * says the service is busy and to come back later, the other says this attempt
 * ran out of time and trying again right now is exactly the thing to do.
 *
 * The common way to hit the timeout is leaving the app mid-import — iOS
 * suspends the request — so telling that person the AI providers are rate
 * limited sends them away from the one action that would work.
 */
function gatewayMessage(error: string): string {
  if (error === 'timeout')
    return 'That took too long — it can happen if the app was in the background while it ran. Tap import again to retry.';
  if (error === 'gateway-unreachable' || /network/i.test(error))
    return 'No connection to the recipe service. Check your internet and try again.';
  return 'The recipe service could not be reached right now. Please try again in a moment.';
}

export async function extractRecipeWithAI(content: string): Promise<ExtractionResult> {
  const res = await callGateway<GeminiReply>('recipe-from-text', { content });

  if (!res.ok) {
    if (isCancelled(res.error)) return { success: false, error: 'cancelled' };
    if (isQuotaError(res.error)) return { success: false, error: QUOTA_MESSAGE };
    return {
      success: false,
      error: gatewayMessage(res.error),
    };
  }

  const recipe = parseRecipeJson(res.data.text ?? '');
  // A model answered but found nothing usable in the content. That is a
  // different message from "the service is down", and the user can act on it.
  if (!recipe || isEmptyRecipe(recipe)) return { success: false, error: NO_RECIPE_ERROR };
  return { success: true, recipe };
}

// Whisper-via-OpenAI used to live here. No OPENAI key was ever configured, so
// the function always returned null; keeping a dead branch that also wanted an
// API key in the bundle was worse than deleting it. Reel audio goes through
// transcribeVideoWithGroq below, which the gateway now performs.
export async function transcribeAudio(): Promise<string | null> {
  return null;
}

// Vision AI: Extract recipe from screenshot image(s)
// Uses Gemini Vision (free) with fallback to OpenAI GPT-4o Vision

// Extract recipe from image using Gemini Vision (FREE)

// Extract recipe from image using OpenAI GPT-4o Vision (PAID)

// Screenshot in, structured recipe out. Vision runs in the gateway; the old
// OpenAI Vision fallback is gone with the rest of the never-configured OpenAI
// path.
export async function extractRecipeFromImage(imageBase64: string): Promise<ExtractionResult> {
  return extractRecipeFromImages([imageBase64]);
}


// Transcribe a reel's spoken audio. The download and the Whisper call both
// happen in the gateway now — this used to run on the phone specifically
// because the Groq key was already there, which is exactly the problem.
export async function transcribeVideoWithGroq(videoUrl: string): Promise<string | null> {
  const res = await callGateway<{ text: string }>('transcribe-video', { videoUrl });
  if (!res.ok) {
    // Every caller has a fallback (caption text, screenshot import), so a
    // failure here is a null, not an error to show.
    console.warn('Transcription unavailable:', res.error);
    return null;
  }
  return res.data.text?.trim() || null;
}

/**
 * The reel itself: frames and narration together.
 *
 * Transcription only ever heard the audio, which misses what people actually
 * post — the ingredients and steps written on screen while the voice talks
 * around them. This hands the video to a model that reads both.
 *
 * Pulling frames out on the phone would need a native module, and pulling
 * them out on the server would need ffmpeg, which the gateway's runtime does
 * not have. Neither is necessary if the model can watch the video.
 */
export async function extractRecipeFromVideo(
  videoUrl: string,
  caption?: string,
  signal?: AbortSignal,
): Promise<ExtractionResult> {
  const res = await callGateway<GeminiReply>('recipe-from-video', { videoUrl, caption }, signal);

  if (!res.ok) {
    if (isCancelled(res.error)) return { success: false, error: 'cancelled' };
    if (isQuotaError(res.error)) return { success: false, error: QUOTA_MESSAGE };
    if (res.error === 'timeout') {
      return {
        success: false,
        error:
          'Watching that reel took longer than we allow for it. Long videos are the usual ' +
          'reason. A screenshot of the recipe works and is instant.',
      };
    }
    if (res.error === 'too-large') {
      return {
        success: false,
        error: 'That reel is too long for us to watch in one go. A screenshot of the recipe works.',
      };
    }
    console.warn('Video extraction failed:', res.error);
    return { success: false, error: 'Could not read that video. A screenshot of the recipe works.' };
  }

  const recipe = parseRecipeJson(res.data.text ?? '');
  if (!recipe || isEmptyRecipe(recipe)) {
    return {
      success: false,
      error:
        res.data.finishReason === 'MAX_TOKENS'
          ? 'That reel had more in it than we could work through in one go. Try a screenshot of the recipe.'
          : NO_RECIPE_ERROR,
    };
  }
  return { success: true, recipe };
}

export async function extractRecipeFromVideoAudio(
  videoUrl: string,
  caption?: string,
): Promise<ExtractionResult> {
  const transcript = await transcribeVideoWithGroq(videoUrl);

  if (!transcript || transcript.length < 20) {
    return { success: false, error: 'No spoken recipe found in this reel’s audio.' };
  }

  // Combine transcript with any caption text for the best extraction.
  const content = [caption?.trim(), `Spoken narration transcript:\n${transcript}`]
    .filter(Boolean)
    .join('\n\n');

  return extractRecipeWithAI(content);
}

// Extract from multiple images (combine results)
export async function extractRecipeFromImages(imagesBase64: string[]): Promise<ExtractionResult> {
  if (imagesBase64.length === 0) {
    return { success: false, error: 'No images provided' };
  }

  // All screenshots go up in one request. The old code called the model once
  // per image and merged the answers by string-matching ingredient names,
  // which split a recipe that ran across two screenshots into two half
  // recipes. One call also spends one unit of quota instead of N.
  const res = await callGateway<GeminiReply>('recipe-from-images', { images: imagesBase64 });

  if (!res.ok) {
    if (isCancelled(res.error)) return { success: false, error: 'cancelled' };
    if (isQuotaError(res.error)) return { success: false, error: QUOTA_MESSAGE };
    return {
      success: false,
      error: gatewayMessage(res.error),
    };
  }

  const recipe = parseRecipeJson(res.data.text ?? '');
  if (!recipe || isEmptyRecipe(recipe)) {
    return {
      success: false,
      error:
        res.data.finishReason === 'MAX_TOKENS'
          ? 'That screenshot had more than we could read in one go. Try cropping to just the recipe.'
          : 'No recipe found in this screenshot. Make sure the ingredients and steps are visible, then try again.',
    };
  }
  return { success: true, recipe };
}
