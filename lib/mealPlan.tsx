import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import { Recipe } from '../data/recipes';
import { weekKey } from './week';
import { useAuth } from './auth';
import { supabase, isMissingColumnError } from './supabase';
import { reportError } from './errorLog';
import { asMealSlot, MealSlot } from './mealSlots';

export type PlannedMeal = {
  id: string;
  recipe: Recipe;
  done?: boolean;
  /** 0 = Monday … 6 = Sunday. Absent on plans saved before days existed; the
   *  board derives one from the position so an old plan still reads as a
   *  week rather than a single overloaded Monday. */
  day?: number;
  /** Which meal of the day this is. Absent on every plan made before the AI
   *  planner existed, and on anything added by hand — the board shows a label
   *  when there is one and nothing when there is not, so an old plan reads
   *  exactly as it always did. Builds on runtime 1.0.0 ignore the field
   *  entirely; it rides along in the saved jsonb and costs them nothing. */
  slot?: MealSlot;
  /** The cook_log row this meal produced when it was ticked off, so unticking
   *  can take it back out again. */
  logId?: string;
};

export type PlansByWeek = Record<string, PlannedMeal[]>;

type MealPlanContextValue = {
  plansByWeek: PlansByWeek;
  // False until the signed-in user's saved plan has been loaded (or resolved as
  // empty for guests). Screens gate auto-seeding on this so a starter plan can't
  // clobber a persisted one before it arrives.
  loaded: boolean;
  // Replace an entire week's plan (used by regenerate / filter changes).
  setWeekPlan: (key: string, plan: PlannedMeal[]) => void;
  // Apply a functional update to a week's plan.
  updateWeekPlan: (key: string, updater: (plan: PlannedMeal[]) => PlannedMeal[]) => void;
  // Append a recipe to a week, skipping duplicates. Returns whether it was added.
  addRecipeToWeek: (key: string, recipe: Recipe) => boolean;
};

const MealPlanContext = createContext<MealPlanContextValue | null>(null);

export function MealPlanProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [plansByWeek, setPlansByWeek] = useState<PlansByWeek>({});
  const [loaded, setLoaded] = useState(false);

  // Per-week JSON snapshot of what's already in the database, so the sync effect
  // only writes weeks that actually changed (and skips freshly-loaded ones).
  const persistedRef = useRef<Record<string, string>>({});
  const flushRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load the signed-in user's plan; clear it on sign-out (guests are session-
  // only, in memory). week_start matches the 'YYYY-MM-DD' key the app computes.
  useEffect(() => {
    let active = true;
    (async () => {
      if (!user) {
        persistedRef.current = {};
        setPlansByWeek({});
        setLoaded(true);
        return;
      }
      setLoaded(false);
      // `day` and `meal_slot` were added by supabase/meal_plan_day_slot.sql.
      // Asked for first and dropped on a database that does not have them yet,
      // because naming an unknown column fails the whole select — which would
      // mean no plan at all rather than a plan without days.
      const read = async (withDays: boolean) =>
        supabase
          .from('meal_plan_items')
          .select(
            withDays
              ? 'id, week_start, recipe, done, sort, day, meal_slot'
              : 'id, week_start, recipe, done, sort',
          )
          .eq('user_id', user.id)
          .order('sort', { ascending: true });

      let { data, error } = await read(true);
      if (error && isMissingColumnError(error)) ({ data } = await read(false));
      if (!active) return;
      const grouped: PlansByWeek = {};
      ((data ?? []) as any[]).forEach(row => {
        const key = row.week_start as string;
        (grouped[key] ??= []).push({
          id: row.id as string,
          recipe: row.recipe as Recipe,
          done: row.done as boolean,
          // Absent on every row written before the migration. The board then
          // falls back to spreading by position, exactly as it always has.
          day: typeof row.day === 'number' ? row.day : undefined,
          slot: asMealSlot(row.meal_slot),
        });
      });
      persistedRef.current = Object.fromEntries(
        Object.entries(grouped).map(([key, plan]) => [key, JSON.stringify(plan)])
      );
      setPlansByWeek(grouped);
      setLoaded(true);
    })();
    return () => {
      active = false;
    };
  }, [user]);

  // Persist changed weeks (debounced). Each changed week is replaced wholesale —
  // delete its rows, then re-insert the current plan with a stable sort order.
  // Debouncing coalesces rapid edits (e.g. "add all to this week") into one write
  // per week and keeps overlapping delete/insert cycles from racing.
  useEffect(() => {
    if (!loaded || !user) return;
    const uid = user.id;
    if (flushRef.current) clearTimeout(flushRef.current);
    flushRef.current = setTimeout(() => {
      Object.entries(plansByWeek).forEach(([key, plan]) => {
        const snapshot = JSON.stringify(plan);
        if (persistedRef.current[key] === snapshot) return;

        (async () => {
          // Replacing a week is a delete followed by an insert, and neither
          // half was checked. Two ways that lost a plan:
          //
          //   The week was marked saved BEFORE the write. A failure left the
          //   app believing it had persisted, so it never tried again and the
          //   plan died with the session.
          //
          //   The delete could succeed and the insert fail, which empties the
          //   week in the database while the screen still shows it.
          //
          // Marking it saved only on success fixes both: an unmarked week is
          // written again on the next change, and until then the client still
          // holds it.
          const del = await supabase
            .from('meal_plan_items')
            .delete()
            .eq('user_id', uid)
            .eq('week_start', key);
          if (del.error) {
            reportError('handled', del.error, { where: 'mealPlan.delete', week: key });
            return;
          }

          if (plan.length) {
            const rows = plan.map((m, i) => ({
              user_id: uid,
              week_start: key,
              recipe: m.recipe,
              done: m.done ?? false,
              sort: i,
              // Clamped here rather than trusted: the board writes 0–6, but a
              // plan loaded from an older client could carry anything, and a
              // row the database rejects takes the whole week's save with it.
              day: typeof m.day === 'number' ? Math.min(6, Math.max(0, Math.round(m.day))) : null,
              meal_slot: m.slot ?? null,
            }));

            let ins = await supabase.from('meal_plan_items').insert(rows);
            if (ins.error && isMissingColumnError(ins.error)) {
              // The migration has not been run. Save what the database does
              // understand — a plan without days beats no plan at all.
              ins = await supabase.from('meal_plan_items').insert(
                rows.map(({ day, meal_slot, ...rest }) => rest),
              );
            }
            if (ins.error) {
              reportError('handled', ins.error, { where: 'mealPlan.insert', week: key });
              return;
            }
          }

          persistedRef.current[key] = snapshot;
        })();
      });
    }, 600);
    return () => {
      if (flushRef.current) clearTimeout(flushRef.current);
    };
  }, [plansByWeek, loaded, user]);

  const setWeekPlan = useCallback((key: string, plan: PlannedMeal[]) => {
    setPlansByWeek(prev => ({ ...prev, [key]: plan }));
  }, []);

  const updateWeekPlan = useCallback(
    (key: string, updater: (plan: PlannedMeal[]) => PlannedMeal[]) => {
      setPlansByWeek(prev => ({ ...prev, [key]: updater(prev[key] ?? []) }));
    },
    []
  );

  const addRecipeToWeek = useCallback((key: string, recipe: Recipe) => {
    let added = false;
    setPlansByWeek(prev => {
      const plan = prev[key] ?? [];
      if (plan.some(m => m.recipe.id === recipe.id)) return prev; // already planned
      added = true;
      return { ...prev, [key]: [...plan, { id: `m${Date.now()}-${recipe.id}`, recipe }] };
    });
    return added;
  }, []);

  return (
    <MealPlanContext.Provider
      value={{ plansByWeek, loaded, setWeekPlan, updateWeekPlan, addRecipeToWeek }}
    >
      {children}
    </MealPlanContext.Provider>
  );
}

export function useMealPlan(): MealPlanContextValue {
  const ctx = useContext(MealPlanContext);
  if (!ctx) throw new Error('useMealPlan must be used within a MealPlanProvider');
  return ctx;
}

// Convenience: the key for the current calendar week.
export const thisWeekKey = () => weekKey(new Date());
