// Which meal of the day a recipe is.
//
// One file so the four names exist exactly once. They are written into the
// database (`recipes.meal_slot`, see supabase/recipe_meal_slot.sql), into a
// saved week plan, into the prompt the planner sends and into the answer it
// parses back. Four copies of a string list is four chances for one of them to
// say "Breakfast" while the others say "breakfast".
//
// The order here is the order of a day, and the board sorts by it.

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export const MEAL_SLOTS: { id: MealSlot; label: string; icon: string }[] = [
  { id: 'breakfast', label: 'Breakfast', icon: '🥐' },
  { id: 'lunch', label: 'Lunch', icon: '🥗' },
  { id: 'dinner', label: 'Dinner', icon: '🍽️' },
  { id: 'snack', label: 'Snack', icon: '🍎' },
];

export const MEAL_SLOT_IDS: MealSlot[] = MEAL_SLOTS.map(s => s.id);

/** Where a slot sits in a day, for sorting. Unknown sorts after all four. */
export function slotOrder(slot?: MealSlot | null): number {
  const i = MEAL_SLOT_IDS.indexOf(slot as MealSlot);
  return i === -1 ? MEAL_SLOT_IDS.length : i;
}

export function slotLabel(slot?: MealSlot | null): string | null {
  return MEAL_SLOTS.find(s => s.id === slot)?.label ?? null;
}

export function slotIcon(slot?: MealSlot | null): string | null {
  return MEAL_SLOTS.find(s => s.id === slot)?.icon ?? null;
}

/**
 * Accept a value only if it is one of the four.
 *
 * Everything that reaches this comes from outside the app's own control — a
 * database column a migration may not have run against, an old saved plan, a
 * language model asked politely for one of four words. Anything else becomes
 * undefined, which every caller already handles as "not stated".
 */
export function asMealSlot(value: unknown): MealSlot | undefined {
  const v = String(value ?? '').trim().toLowerCase();
  return (MEAL_SLOT_IDS as string[]).includes(v) ? (v as MealSlot) : undefined;
}
