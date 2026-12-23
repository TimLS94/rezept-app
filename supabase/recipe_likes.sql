-- ============================================================================
-- Ein Like ist ein Like, kein Lesezeichen.
--
-- recipe_engagement() zählte bisher die Zeilen aus favorite_recipes und gab sie
-- als `favorited` zurück — und EngagementRow schrieb genau diese Zahl auf die
-- Creator-Seite als "likes". Ein Favorit ist bei uns aber etwas Privates: eine
-- eigene Sammlung, ein eigener jsonb-Schnappschuss, damit er den Autor
-- überlebt. Dieses private Ablegen wurde als öffentliche Zustimmung
-- veröffentlicht. Zwei verschiedene Handlungen, eine Zahl.
--
-- Deshalb eine eigene Tabelle. Sie ist bewusst dünner als favorite_recipes:
-- ein Like muss nichts überleben. Wird das Rezept gelöscht, verschwindet es
-- mit, denn ein Like an einem Rezept, das es nicht mehr gibt, ist nichts.
-- Darum uuid mit FK statt text wie bei favorite_recipes: geliked wird nur, was
-- ein Creator veröffentlicht hat.
--
-- `favorited` bleibt in der Antwort stehen, obwohl die App es nicht mehr als
-- Likes anzeigt. Ein Bündel, das dieses SQL schon hat, aber das OTA noch
-- nicht, liest weiter `favorited` und verhält sich exakt wie vorher — statt
-- auf einem fehlenden Feld leer auszugehen.
--
-- Der saubere Schnitt ist gewollt: die bestehenden Favoriten werden NICHT als
-- Likes übernommen. Die angezeigten Zahlen fallen damit auf null, bis jemand
-- wirklich likt. Wer favorisiert hat, hat sich etwas gemerkt — das als
-- Zustimmung zu zählen wäre genau der Fehler, den diese Datei behebt.
--
-- Idempotent. Im Supabase SQL Editor ausführen.
-- ============================================================================

begin;

create table if not exists public.recipe_likes (
  user_id    uuid not null references auth.users(id) on delete cascade,
  recipe_id  uuid not null references public.recipes(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, recipe_id)
);

-- Der Primärschlüssel deckt (user_id, recipe_id) ab, gezählt wird aber nach
-- recipe_id allein — ohne diesen Index wäre jede Zählung ein Seq Scan.
create index if not exists recipe_likes_recipe_idx
  on public.recipe_likes (recipe_id);

alter table public.recipe_likes enable row level security;

-- Wer was geliked hat, geht nur die Person selbst etwas an. Nach außen gibt es
-- ausschließlich Summen, und die kommen aus den SECURITY-DEFINER-Funktionen
-- unten — niemals Zeilen.
do $$
begin
  if not exists (select 1 from pg_policies
                  where tablename = 'recipe_likes' and policyname = 'Users view own likes') then
    create policy "Users view own likes" on public.recipe_likes
      for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies
                  where tablename = 'recipe_likes' and policyname = 'Users add own likes') then
    create policy "Users add own likes" on public.recipe_likes
      for insert with check (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies
                  where tablename = 'recipe_likes' and policyname = 'Users remove own likes') then
    create policy "Users remove own likes" on public.recipe_likes
      for delete using (auth.uid() = user_id);
  end if;
end $$;

grant select, insert, delete on public.recipe_likes to authenticated;

-- ── Die Zählfunktionen bekommen `liked` ───────────────────────────────────
-- Ersetzt die Fassung aus engagement_counts_total.sql. Von dort unverändert
-- übernommen: cooked zählt Vorgänge (count(*)), favorited und saved zählen
-- Personen. Nur `liked` kommt hinzu.
create or replace function public.recipe_engagement(p_recipe_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'cooked',    (select count(*)                from public.cook_log        where recipe_id = p_recipe_id::text),
    'liked',     (select count(*)                from public.recipe_likes    where recipe_id = p_recipe_id),
    'favorited', (select count(distinct user_id) from public.favorite_recipes where recipe_id = p_recipe_id::text),
    'saved',     (select count(distinct user_id) from public.cookbook_saves   where recipe_id = p_recipe_id)
  );
$$;

create or replace function public.creator_engagement(p_creator_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with mine as (
    select id, id::text as rid from public.recipes where influencer_id = p_creator_id
  )
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'cooked',    (select count(*) from public.cook_log where recipe_id in (select rid from mine)),
      'liked',     (select count(*) from public.recipe_likes where recipe_id in (select id from mine)),
      'favorited', (select count(distinct (user_id, recipe_id)) from public.favorite_recipes where recipe_id in (select rid from mine)),
      'saved',     (select count(distinct (user_id, recipe_id)) from public.cookbook_saves where recipe_id::text in (select rid from mine))
    ),
    'perRecipe', coalesce((
      select jsonb_object_agg(rid, jsonb_build_object(
        'cooked',    (select count(*)                from public.cook_log        c where c.recipe_id = mine.rid),
        'liked',     (select count(*)                from public.recipe_likes    l where l.recipe_id = mine.id),
        'favorited', (select count(distinct user_id) from public.favorite_recipes f where f.recipe_id = mine.rid),
        'saved',     (select count(distinct user_id) from public.cookbook_saves  s where s.recipe_id::text = mine.rid)
      ))
      from mine
    ), '{}'::jsonb)
  );
$$;

commit;

-- ── Verify ─────────────────────────────────────────────────────────────────
--   select public.recipe_engagement('<eine-rezept-uuid>');
--     → muss jetzt einen Schlüssel "liked" enthalten
--   select count(*) from public.recipe_likes;   → 0, der saubere Schnitt
