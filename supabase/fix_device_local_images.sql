-- Imported cookbook recipes whose picture is a device path, not a URL.
--
-- app/cookbook/import.tsx saved ImagePicker's own URI as the recipe's image:
-- a file:// path inside the app's cache directory. It renders for as long as
-- that cache survives — so a photographed recipe looked right at import and
-- lost its picture a day or so later — and it never renders on a second
-- device at all. No screen has an onError fallback, so a dead path is a grey
-- box with no way back.
--
-- The import no longer does this: the photo is uploaded to Storage while its
-- bytes are still in memory, and imageToSave() refuses to write a device path
-- whatever happens. app/creator/import.tsx has done it correctly all along —
-- only the user-facing cookbook import was wrong.
--
-- The bytes those rows pointed at are gone; iOS purged them. There is nothing
-- to recover and nothing to re-upload. The stock photo is all that is left to
-- offer, and it beats a grey box.

-- ── 1. Look first. Run this on its own and read the answer. ────────────────
select
  count(*)                                              as rows_affected,
  count(distinct user_id)                               as people_affected
from public.my_recipes
where image_url is not null
  and (image_url like 'file://%' or image_url like '/%');

-- Which ones, so the number is not just a number:
--
--   select user_id, title, image_url from public.my_recipes
--   where image_url like 'file://%' or image_url like '/%'
--   order by created_at desc;

-- ── 2. Then the write. ────────────────────────────────────────────────────
begin;

update public.my_recipes
set image_url = 'https://images.unsplash.com/photo-1495521821757-a1efb6729352?w=800'
where image_url is not null
  and (image_url like 'file://%' or image_url like '/%');

-- The catalogue should have none of these — the creator import always
-- uploaded. Included so the claim is checked rather than asserted; if this
-- reports a row, the assumption above was wrong and it is worth knowing.
update public.recipes
set image_url = 'https://images.unsplash.com/photo-1495521821757-a1efb6729352?w=800'
where image_url is not null
  and (image_url like 'file://%' or image_url like '/%');

commit;

-- ── 3. Verify. Both counts must be 0. ─────────────────────────────────────
--
--   select
--     (select count(*) from public.my_recipes
--       where image_url like 'file://%' or image_url like '/%') as cookbook_left,
--     (select count(*) from public.recipes
--       where image_url like 'file://%' or image_url like '/%') as catalogue_left;
