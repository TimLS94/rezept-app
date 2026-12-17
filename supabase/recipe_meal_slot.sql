-- ============================================================================
-- Welche Mahlzeit ein Rezept ist: `meal_slot`.
--
-- Der Wochenplaner soll einen Tag in Frühstück, Mittag, Abend und Snack
-- aufteilen können. Bis hierher wusste der Code nichts davon: `tags` sagt
-- "high-protein", `categories` sagt "quick" — keines sagt, ob das Ding um acht
-- Uhr morgens oder um acht Uhr abends auf den Tisch kommt. Ein Plan, der
-- Schokoladenmousse zum Frühstück stellt, ist kein Plan.
--
-- Die Spalte ist optional und bleibt es. Der Creator kann sie setzen, und dann
-- gilt sie; lässt er sie leer, ordnet das Modell das Rezept beim Planen selbst
-- ein. Eine Pflichtangabe hätte bedeutet, 88 bestehende Rezepte nachzupflegen,
-- bevor das Feature überhaupt etwas kann.
--
-- ── Warum sie NICHT in RECIPE_LIST_COLUMNS steht ──────────────────────────
-- `recipes` hat kein Tabellen-SELECT mehr, sondern Spaltenrechte (siehe
-- lock_recipe_content.sql). Eine Abfrage, die eine nicht freigegebene Spalte
-- nennt, scheitert KOMPLETT — nicht das Feld, die ganze Zeile. Genau so hat
-- `nutrition` einmal den ganzen Katalog leer aussehen lassen. Deshalb liest
-- lib/planner.ts die Spalte in einer eigenen, fehlertoleranten Abfrage: läuft
-- dieses SQL nicht, fehlen dem Planer die Creator-Angaben und er schätzt — die
-- App bleibt heil.
--
-- Idempotent. Im Supabase SQL Editor ausführen.
-- ============================================================================

begin;

alter table public.recipes    add column if not exists meal_slot text;
alter table public.my_recipes add column if not exists meal_slot text;

-- Vier Werte oder nichts. Ohne Constraint schreibt der nächste Import
-- irgendwann 'Breakfast' oder 'dessert' hinein, und der Planer bekommt eine
-- Kategorie, die es im Client nicht gibt.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'recipes_meal_slot_check'
  ) then
    alter table public.recipes add constraint recipes_meal_slot_check
      check (meal_slot is null or meal_slot in ('breakfast','lunch','dinner','snack'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'my_recipes_meal_slot_check'
  ) then
    alter table public.my_recipes add constraint my_recipes_meal_slot_check
      check (meal_slot is null or meal_slot in ('breakfast','lunch','dinner','snack'));
  end if;
end $$;

-- Lesbar für alle: die Angabe ist so öffentlich wie der Titel. my_recipes
-- braucht nichts, dort gilt weiterhin das Tabellenrecht über RLS.
grant select (meal_slot) on public.recipes to authenticated, anon;

-- ── Der Entwurfs-Pfad muss die Angabe auch durchreichen ────────────────────
-- admin_draft_for_creator() baut das INSERT aus benannten Schlüsseln. Ein
-- zusätzliches meal_slot im jsonb würde kommentarlos verschwinden — und ein
-- Feld, das ausgefüllt wird und nirgends ankommt, ist schlimmer als keins.
-- Die Funktion steht im Original in admin_creator_tools.sql; dies ist ein
-- create or replace mit genau einer zusätzlichen Spalte. Ändert sich dort
-- etwas, muss es hier mit.
create or replace function public.admin_draft_for_creator(p_creator uuid, p_recipe jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare is_admin boolean; target_role text; new_id uuid;
        c_name text; c_handle text; c_avatar text;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  select role, coalesce(nullif(full_name, ''), 'Creator'), username, avatar_url
    into target_role, c_name, c_handle, c_avatar
  from public.profiles where id = p_creator;

  if target_role is null then
    return jsonb_build_object('ok', false, 'error', 'no_such_account');
  end if;
  if target_role not in ('creator', 'admin') then
    return jsonb_build_object('ok', false, 'error', 'not_a_creator');
  end if;

  if coalesce(btrim(p_recipe->>'title'), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'needs_title');
  end if;

  insert into public.recipes (
    title, description, image_url, prep_time, cook_time, servings, calories,
    cost, difficulty, kid_approved, tags, ingredients, instructions,
    nutrition, cuisines, equipment, meal_slot,
    influencer_id, influencer_name, influencer_handle, influencer_avatar,
    is_active, is_paid, drafted_by
  ) values (
    left(coalesce(p_recipe->>'title', ''), 200),
    p_recipe->>'description',
    p_recipe->>'image_url',
    nullif(p_recipe->>'prep_time', '')::int,
    nullif(p_recipe->>'cook_time', '')::int,
    coalesce(nullif(p_recipe->>'servings', '')::int, 4),
    nullif(p_recipe->>'calories', '')::int,
    coalesce(nullif(p_recipe->>'cost', '')::numeric, 0),
    coalesce(nullif(p_recipe->>'difficulty', ''), 'Easy'),
    false,
    case when p_recipe ? 'tags' then
      (select array_agg(value::text) from jsonb_array_elements_text(p_recipe->'tags'))
    end,
    p_recipe->'ingredients',
    p_recipe->'instructions',
    p_recipe->'nutrition',
    case when p_recipe ? 'cuisines' then
      (select array_agg(value::text) from jsonb_array_elements_text(p_recipe->'cuisines'))
    end,
    case when p_recipe ? 'equipment' then
      (select array_agg(value::text) from jsonb_array_elements_text(p_recipe->'equipment'))
    end,
    -- Der Constraint oben lässt nur die vier Werte durch; alles andere wird
    -- hier zu NULL, statt das ganze INSERT scheitern zu lassen.
    case when p_recipe->>'meal_slot' in ('breakfast','lunch','dinner','snack')
         then p_recipe->>'meal_slot' end,
    p_creator,
    c_name,
    '@' || coalesce(nullif(c_handle, ''), split_part(c_name, ' ', 1)),
    c_avatar,
    -- The three that are not arguments. Hidden, free, unpriced — and there is
    -- no parameter that could make them anything else.
    false,
    false,
    auth.uid()
  )
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', new_id);
end; $$;

grant execute on function public.admin_draft_for_creator(uuid, jsonb) to authenticated;

commit;

-- ── Verify ─────────────────────────────────────────────────────────────────
--   select column_name from information_schema.columns
--    where table_name = 'recipes' and column_name = 'meal_slot';
--   select has_column_privilege('anon', 'public.recipes', 'meal_slot', 'select');
