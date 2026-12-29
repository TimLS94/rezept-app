-- Five live recipes carried a bare calorie figure: `calories` set, `nutrition`
-- absent. With no `estimated` flag, caloriesLabel() drops the tilde and prints
-- "800 cal" as though somebody had measured it. Nobody had — the extraction
-- prompt asked the model to guess a calorie count from the dish's name, and
-- these five were saved without anyone tapping Estimate.
--
-- The import path no longer produces that state (lib/openai.ts →
-- withNutrition, and both extraction prompts now ask for all four figures).
-- This file is the five that were already out.
--
-- The figures below were worked out per ingredient from standard composition
-- tables and divided by the recipe's own serving count, the same rule
-- NUTRITION_PROMPT gives the model. They cross-check against 4/4/9 kcal per
-- gram to within 2%, except the Dino Volcano at 6% (rounding on large
-- quantities). They are derived, not measured, so they carry `estimated`.
--
-- Run once. Safe to re-run: the where clause only touches rows that still
-- have no nutrition block, so it will not overwrite a figure somebody has
-- since entered by hand.

begin;

-- One-Pot Creamy Salmon Pasta
--   was: 800 cal, no macros, unflagged
--   now: 1100 cal, 46g protein, 49g carbs, 78g fat, flagged as an estimate
update public.recipes set
  calories  = 1100,
  nutrition = '{"calories": 1100, "protein": 46, "carbs": 49, "fat": 78, "estimated": true, "estimated_at": "2026-12-29T08:36:09.000Z"}'::jsonb
where id = 'dfd72e0e-2a98-4b2d-8099-abdb832439e9'
  and (nutrition is null or nutrition->>'calories' is null);
-- Crispy Chicken Mac & Cheese
--   was: 700 cal, no macros, unflagged
--   now: 468 cal, 15g protein, 44g carbs, 25g fat, flagged as an estimate
update public.recipes set
  calories  = 468,
  nutrition = '{"calories": 468, "protein": 15, "carbs": 44, "fat": 25, "estimated": true, "estimated_at": "2026-12-29T08:36:09.000Z"}'::jsonb
where id = '942a02f0-356d-4a9a-b417-93034f505395'
  and (nutrition is null or nutrition->>'calories' is null);
-- Jurassic Dino Volcano
--   was: 600 cal, no macros, unflagged
--   now: 832 cal, 27g protein, 114g carbs, 35g fat, flagged as an estimate
update public.recipes set
  calories  = 832,
  nutrition = '{"calories": 832, "protein": 27, "carbs": 114, "fat": 35, "estimated": true, "estimated_at": "2026-12-29T08:36:09.000Z"}'::jsonb
where id = '3c4f87e2-8dce-4d1e-a0d4-1e08a9645512'
  and (nutrition is null or nutrition->>'calories' is null);
-- One Pot Garlic Parm Cheesy Spaghettios
--   was: 450 cal, no macros, unflagged
--   now: 373 cal, 18g protein, 41g carbs, 15g fat, flagged as an estimate
update public.recipes set
  calories  = 373,
  nutrition = '{"calories": 373, "protein": 18, "carbs": 41, "fat": 15, "estimated": true, "estimated_at": "2026-12-29T08:36:09.000Z"}'::jsonb
where id = '67a54e28-2aaa-4347-af05-94e5cd6cca84'
  and (nutrition is null or nutrition->>'calories' is null);
-- Banana Shallot Tarte Tatin
--   was: 420 cal, no macros, unflagged
--   now: 586 cal, 11g protein, 65g carbs, 32g fat, flagged as an estimate
update public.recipes set
  calories  = 586,
  nutrition = '{"calories": 586, "protein": 11, "carbs": 65, "fat": 32, "estimated": true, "estimated_at": "2026-12-29T08:36:09.000Z"}'::jsonb
where id = '7686d49e-a29d-4733-8b01-f3021aeb33c0'
  and (nutrition is null or nutrition->>'calories' is null);

commit;

-- Verify — every row should come back with estimated = true and four figures:
--
--   select title, calories, nutrition
--   from public.recipes
--   where id in (
--     'dfd72e0e-2a98-4b2d-8099-abdb832439e9',
--     '942a02f0-356d-4a9a-b417-93034f505395',
--     '3c4f87e2-8dce-4d1e-a0d4-1e08a9645512',
--     '67a54e28-2aaa-4347-af05-94e5cd6cca84',
--     '7686d49e-a29d-4733-8b01-f3021aeb33c0'
--   );
--
-- And the count that should now be zero:
--
--   select count(*) from public.recipes
--   where is_active and coalesce(calories, 0) > 0
--     and coalesce((nutrition->>'estimated')::boolean, false) = false;
