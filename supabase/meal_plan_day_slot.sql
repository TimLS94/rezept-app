-- ============================================================================
-- Der Wochenplan merkt sich endlich, WANN etwas gekocht wird.
--
-- meal_plan_items speichert recipe, done und sort — und sonst nichts. Der Tag
-- stand nur im Arbeitsspeicher: components/WeekPlanBoard.tsx kann ein Gericht
-- von Donnerstag auf Samstag ziehen, die App schreibt daraufhin die ganze
-- Woche neu, und der Tag fällt dabei still unter den Tisch. Beim nächsten
-- Start verteilt dayOf() die Gerichte wieder nach Position (`index % 7`), also
-- genau so, wie sie vorher dastanden. Das Verschieben hat nie einen Neustart
-- überlebt.
--
-- Aufgefallen ist es beim Bau des AI-Planers, und für den ist es tödlich: drei
-- Mahlzeiten am Tag sind 21 Einträge, und nach `index % 7` landen Montag
-- Frühstück, Mittag und Abend auf Montag, Dienstag und Mittwoch.
--
-- `meal_slot` kommt gleich mit: es ist dieselbe Frage ("wo in der Woche steht
-- das"), dieselbe Zeile und derselbe Schreibvorgang.
--
-- meal_plan_items hat keine Spaltenrechte, sondern RLS auf user_id = auth.uid()
-- — anders als recipes. Es ist also kein grant nötig, und eine zusätzliche
-- Spalte kann hier keine bestehende Abfrage mit in den Abgrund reißen.
-- lib/mealPlan.tsx liest und schreibt beide trotzdem fehlertolerant, damit ein
-- Bündel, das vor diesem SQL draußen ist, seinen Plan weiter speichert.
--
-- Idempotent. Im Supabase SQL Editor ausführen.
-- ============================================================================

begin;

-- 0 = Montag … 6 = Sonntag. Keine Prüfung auf 0..6: der Client klemmt den Wert
-- bereits ab, und ein Plan, der wegen einer 7 gar nicht erst speichert, wäre
-- ein schlechterer Tausch als ein Gericht an der falschen Stelle.
alter table public.meal_plan_items add column if not exists day smallint;

-- Dieselben vier Werte wie recipes.meal_slot.
alter table public.meal_plan_items add column if not exists meal_slot text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'meal_plan_items_meal_slot_check'
  ) then
    alter table public.meal_plan_items add constraint meal_plan_items_meal_slot_check
      check (meal_slot is null or meal_slot in ('breakfast','lunch','dinner','snack'));
  end if;
end $$;

commit;

-- ── Verify ─────────────────────────────────────────────────────────────────
--   select column_name from information_schema.columns
--    where table_name = 'meal_plan_items' and column_name in ('day','meal_slot');
