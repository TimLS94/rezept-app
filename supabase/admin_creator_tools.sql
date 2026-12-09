-- ============================================================================
-- Two things an admin needs before there are any creators to administer.
--
--  1. Make someone a creator who never applied. admin_decide_creator() can
--     only approve an existing application (creator_applications.sql:150
--     returns 'no_application' otherwise) — correct for a queue, useless for
--     the first few creators, who are people you already know and who will
--     never see the application screen.
--
--  2. Draft a recipe ON BEHALF OF a creator, without being able to publish
--     it. The insert policy on recipes requires influencer_id = auth.uid(),
--     so an admin cannot create a recipe owned by someone else at all.
--
-- ── Why the admin cannot publish, in one place ─────────────────────────────
-- Not a rule in the app. Two facts about the database:
--
--   * This function hard-codes is_active = false, is_paid = false and leaves
--     price_cents null. It takes no argument that could change any of them.
--   * Everything afterwards goes through "Creators can update their own
--     recipes", which is `using (auth.uid() = influencer_id)` and has no
--     admin clause. An admin cannot update, activate or price a recipe owned
--     by someone else — not through the app, not through the API, not with
--     the anon key and a curl command.
--
-- So the only account that can put a draft in front of the public is the
-- creator it belongs to, and the only thing an admin can do is hand them one.
--
-- Run in the Supabase SQL Editor.
-- ============================================================================

begin;

-- ── Who prepared a draft ───────────────────────────────────────────────────
-- An audit trail, and the thing the creator's Studio reads to say "SpoonDrop
-- prepared this for you" instead of showing a recipe that silently appeared.
alter table public.recipes
  add column if not exists drafted_by uuid references public.profiles(id);

-- select was revoked wholesale by lock_recipe_content.sql and is granted
-- column by column since. A query naming an ungranted column fails ENTIRELY,
-- taking every other column with it — so a new column is invisible until it
-- is named here, and the Studio that reads it would otherwise go blank.
grant select (drafted_by) on public.recipes to anon, authenticated;


-- ── 1. Promote a known person, by email ────────────────────────────────────
create or replace function public.admin_make_creator(p_email text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare is_admin boolean; target uuid; current_role_name text;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  select id into target from auth.users where lower(email) = lower(btrim(p_email)) limit 1;
  if target is null then
    -- Named plainly: the usual cause is that the person has not signed up
    -- yet, and "failed" would send an admin hunting for a bug instead of
    -- asking them to create an account first.
    return jsonb_build_object('ok', false, 'error', 'no_such_account');
  end if;

  select role into current_role_name from public.profiles where id = target;
  if current_role_name = 'admin' then
    -- Never downgrade an admin to creator, the same rule
    -- admin_decide_creator() follows.
    return jsonb_build_object('ok', false, 'error', 'is_admin');
  end if;
  if current_role_name = 'creator' then
    return jsonb_build_object('ok', true, 'already', true, 'user_id', target);
  end if;

  update public.profiles set role = 'creator' where id = target;

  -- Recorded as a decided application even though nobody applied. The queue
  -- is the only audit trail there is for who became a creator and why, and a
  -- creator who appears in no record at all is the one nobody can explain in
  -- six months. The note says it was a direct invitation.
  insert into public.creator_applications (user_id, status, decided_at, decided_by, note)
  values (target, 'approved', now(), auth.uid(),
          left(coalesce(p_note, 'Invited directly by an admin; no application.'), 1000))
  on conflict (user_id) do update
    set status = 'approved', decided_at = now(), decided_by = auth.uid(),
        note = left(coalesce(p_note, 'Invited directly by an admin; no application.'), 1000);

  return jsonb_build_object('ok', true, 'user_id', target);
end; $$;

grant execute on function public.admin_make_creator(text, text) to authenticated;


-- ── 2. The creators an admin can draft for ─────────────────────────────────
-- profiles is hardened against client reads, so the admin screen cannot
-- simply select them. This hands back the minimum a picker needs.
create or replace function public.admin_list_creators()
returns jsonb language plpgsql security definer set search_path = public as $$
declare is_admin boolean;
begin
  select role = 'admin' into is_admin from public.profiles where id = auth.uid();
  if not coalesce(is_admin, false) then
    return jsonb_build_object('ok', false, 'error', 'not_admin');
  end if;

  return jsonb_build_object('ok', true, 'creators', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'email', u.email,
             'name', coalesce(nullif(p.full_name, ''), u.email),
             'username', p.username,
             'drafts', (select count(*) from public.recipes r
                        where r.influencer_id = p.id and r.is_active = false)
           ) order by coalesce(nullif(p.full_name, ''), u.email))
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.role = 'creator'
  ), '[]'::jsonb));
end; $$;

grant execute on function public.admin_list_creators() to authenticated;


-- ── 3. Draft a recipe for a creator ────────────────────────────────────────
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
    -- Drafting for someone who cannot publish leaves the recipe stranded:
    -- invisible to everyone, and its owner has no Studio to find it in.
    return jsonb_build_object('ok', false, 'error', 'not_a_creator');
  end if;

  -- Checked before the insert, not after. A draft with no title is one the
  -- creator cannot identify in a list of drafts, which is the only place it
  -- will ever be seen.
  if coalesce(btrim(p_recipe->>'title'), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'needs_title');
  end if;

  insert into public.recipes (
    title, description, image_url, prep_time, cook_time, servings, calories,
    cost, difficulty, kid_approved, tags, ingredients, instructions,
    nutrition, cuisines, equipment,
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
--   select public.admin_make_creator('someone@example.com', 'First ten, invited at launch');
--   select public.admin_list_creators();
--
-- ── How NOT to check that an admin cannot publish ──────────────────────────
-- Not this, however convincing it looks:
--
--   update public.recipes set is_active = true where influencer_id <> auth.uid();
--
-- The SQL Editor runs as postgres, which bypasses row-level security
-- entirely, so this tests nothing about the policy. It reports "0 rows" for
-- an unrelated reason: auth.uid() is NULL outside a request, `x <> NULL` is
-- NULL rather than true, and the WHERE clause therefore matches nothing. It
-- would print 0 rows just as cheerfully with every policy on the table
-- dropped — which is the opposite of a test.
--
-- What can be checked here is the policy itself:
--
--   select polname, pg_get_expr(polqual, polrelid) as using_expression
--   from pg_policy
--   where polrelid = 'public.recipes'::regclass and polcmd = 'w';
--
-- It must read `(auth.uid() = influencer_id)` and mention no role. An admin
-- clause appearing in that expression is the one change that would quietly
-- turn "we prepare drafts" into "we publish on your behalf".
--
-- And the real test is the app: signed in as the admin, open someone else's
-- recipe and try to set it Live. Nothing happens, because the request
-- carries a JWT and RLS applies to it.
