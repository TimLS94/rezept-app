# Map

**Read this before building anything. Update it in the same commit as the change, never afterwards.**

Its companion is `docs/GLOSSARY.md`, which lists every capability and the file
that owns it. This one orients; that one enumerates. Check both before
concluding something does not exist.

This file exists because searching a codebase answers only the question you
thought to ask. In one week that produced three confident, wrong claims: that
there was no creator profile editor, that deleting a creator destroyed other
people's purchases, and that the privacy policy omitted three processors. All
three were already handled. Nobody had written down that they were.

It says *what exists and where*. It does not say *why* — the why lives in the
comment at the top of the file that does the thing, and duplicating it here
would create two versions that disagree within a month.

---

## What this is

SpoonDrop. Recipe discovery, meal planning and a creator marketplace.

| | |
|---|---|
| App | Expo SDK 54, React Native, expo-router |
| Backend | Supabase, project `lcjnrpakgyxlagbdigmz`, region us-west-1 |
| Purchases | RevenueCat → App Store |
| Website | `website/`, served by Netlify at spoondrop.app |
| Store | Live since 2026-11-15. US only. Bundle `com.spoondrop.app` |
| Publisher | Lion Lane LLC (Apple Team `886W9YK4YX`) since 2026-12-05 |

Runtime versions matter: an OTA update reaches only builds whose
`runtimeVersion` matches, and `app.json` derives it from `version`. 1.0.1 is
what is in the store, so publishing to that runtime now reaches real users.

---

## Screens

| Route | File | What it is |
|---|---|---|
| `/(tabs)/home` | `app/(tabs)/home.tsx` | One suggestion for tonight, search, shortcuts |
| `/(tabs)/discover` | `app/(tabs)/discover.tsx` | Swipe stack. Tap the photo to open a recipe |
| `/(tabs)/cookbook` | `app/(tabs)/cookbook.tsx` | Saved, bought and imported recipes |
| `/(tabs)/budget` | `app/(tabs)/budget.tsx` | The **Planner**. Named budget because budgeting was the plan; `FEATURES.budget` is off |
| `/(tabs)/shopping` | `app/(tabs)/shopping.tsx` | One list, by category or by recipe |
| `/(tabs)/creator` | `app/(tabs)/creator.tsx` | **Studio**. Creator/admin only |
| `/(tabs)/profile` | `app/(tabs)/profile.tsx` | The consumer's own profile |
| `/recipe/[id]` | `app/recipe/[id].tsx` | A recipe, cook mode, add to list |
| `/creator/[handle]` | `app/creator/[handle].tsx` | A creator's public page, membership, social links |
| `/creator/profile` | `app/creator/profile.tsx` | **The creator profile editor.** Name, handle, bio, avatar, the three links, prices |
| `/creator/upload` | `app/creator/upload.tsx` | Write a recipe by hand |
| `/creator/import` | `app/creator/import.tsx` | Import from a link, video, screenshots or text |
| `/creator/earnings` | `app/creator/earnings.tsx` | This month's estimate and past payouts |
| `/fridge` | `app/fridge.tsx` | Fridge scan, three shelves |
| `/settings` | `app/settings.tsx` | Email, password, export, delete account, admin link |
| `/admin` | `app/admin.tsx` | Dashboard, creators, payouts, applications, reports |
| `/privacy`, `/terms`, `/imprint` | `app/*.tsx` | Legal text. `website/privacy.html` and `terms.html` are **generated from these** by `website/_generate.py` |

---

## Feature flags — `lib/features.ts`

| Flag | State | Effect |
|---|---|---|
| `budget` | **off** | Planner stays a pure weekly plan, no costs |
| `partnerCheckout` | **off** | Instacart/Walmart export options show "coming soon" |
| `creatorInstagramImport` | **on** | Instagram link import, creators only, for App Review 5.2.2 |
| `publicRecipeUploads` | **off** | Only creator/admin may upload |
| `payments` | **unused** | Stale. Payments work; nothing reads this flag |

---

## Server — `supabase/functions/`

| Function | Called by | Notes |
|---|---|---|
| `ai-gateway` | the app | All AI. Gemini 2.5 Flash; Groq Llama 3.3 as a text-only fallback. Keys live here, never in the app |
| `verify-purchase` | the app, after a purchase | Asks RevenueCat what was really bought, then writes the entitlement |
| `revenuecat-webhook` | RevenueCat | Renewals, expiries, refunds. **`verify_jwt = false`** — it carries its own shared secret, declared in `supabase/config.toml` |
| `sync-entitlements` | the app | Re-checks one account's entitlement |
| `extract-video-recipe` | the app | Video → recipe |
| `instacart-list` | nothing yet | Built, no API key, gated behind `partnerCheckout` |
| `stripe-connect` | the app | Returns `not_configured` until `STRIPE_SECRET_KEY` is set. It is not set |
| `admin` | nothing | A web dashboard that cannot work: Supabase serves edge-function HTML as text/plain |
| `alerts` | pg_cron | Hourly health alerts |
| `share` | share links | Public recipe share pages |

**Secrets** (`npx supabase secrets list`): Gemini, Groq, Bright Data, RapidAPI,
RevenueCat (key + webhook secret). `ALLOW_SANDBOX_PURCHASES` is set **only
while a build is in App Review** and unset afterwards.

---

## Email — Resend SMTP, since 2026-12-15

Supabase sends every authentication mail (sign-up, password reset, email
change) through Resend as `team@spoondrop.app`. It used Supabase's built-in
sender before that: tightly rate-limited, arriving from a Supabase domain,
and — the reason for the move — the templates cannot be edited at all
without custom SMTP.

| Piece | Where | Notes |
|---|---|---|
| SMTP | Supabase → Authentication → Emails → SMTP Settings | `smtp.resend.com:465`, user `resend`, password is a Resend API key |
| DNS | Netlify DNS for `spoondrop.app` | `resend._domainkey` (DKIM), `send` + `rsend` (CNAME, Resend's own MAIL FROM), `_dmarc` (`p=none`) |
| Zoho | untouched | MX and the root SPF still point at Zoho. Resend verifies by CNAME, so the two do not collide — do not "merge SPF" |
| Redirect allow-list | Supabase → Authentication → URL Configuration | `https://spoondrop.app/auth-callback` must be listed or Supabase refuses the redirect |
| Confirmation page | `website/auth-callback.html` | What the link opens. Listed in the AASA, so a phone opens the app and a computer reads the page instead of an error |
| Code entry | `app/settings.tsx` | `{{ .Token }}` in the Change Email template. Secure email change asks **both** addresses, each with its own code |
| Where links land | `lib/supabase.ts` → `AUTH_REDIRECT` | One constant for every auth email. Never the app scheme: a computer cannot open `spoondrop://` |
| **Code length: 8, not 6** | Supabase → Authentication → Sign In / Providers → Email → Email OTP Length | The setting allows 6–10. **Never cap a code field** — `maxLength={6}` and `slice(0, 6)` both truncated a valid code as it was typed, and the server then rejected it as wrong |

**Four templates, and Supabase picks by the ACCOUNT's state, not by what the
user was doing.** This is the single most confusing thing in the whole auth
setup and it cost most of a day:

| What the user does | The call | Template Supabase sends |
|---|---|---|
| Signs up | `signUp` | Confirm sign up |
| Signs in without a password | `signInWithOtp` | Magic link or OTP — **but Confirm sign up if the address is unconfirmed** |
| Forgets their password | `resetPasswordForEmail` | Reset password |
| Changes their email | `updateUser({ email })` | Change email address, **twice** — old and new address, each with its own code |

`{{ .Token }}` is the 6-digit code and `{{ .ConfirmationURL }}` the link; a
template may carry both, and all four do. A template without `{{ .Token }}`
sends a link only — which is how a screen asking for six digits ended up
paired with an email that had none.

The recovery link does not just sign you in: `app/auth-callback.tsx` reads
`type=recovery` and routes to `/reset-password`, because arriving signed in
with the old password still set is the failure that started all this.

iOS reads the AASA at install or update, so the `/auth-callback*` path reaches
the app only on builds installed after 2026-12-15. The page covers the rest.

---

## Public creator pages — `spoondrop.app/@handle`

One file, one route, no per-creator generation: `website/creator.html` reads
the handle out of the path and fetches the profile and recipe list at load.
A creator's address therefore works the moment two things are true —
`is_creator` and a handle — with nothing to deploy.

| Piece | Where | Notes |
|---|---|---|
| The page | `website/creator.html` | Anon key in the source, as in the app. Reads the same public column subset as `app/creator/[handle].tsx`, never `select('*')` |
| Routing | `website/_redirects` | `/@* -> /creator.html 200`. A rewrite, not a redirect, so the path still carries the handle |
| Handle required | `app/creator/profile.tsx`, `lib/creatorProfile.ts` | `handleProblem()`. Lower-cased as it is typed, so what is shown is what is stored |
| Uniqueness | `supabase/unique_creator_handle.sql` | ✅ live since 2026-12-16. Without it two creators could claim one address |

Only live recipes are listed (`is_active`), and paid ones show as a title and
a photo — ingredients and steps are never fetched.

**Known limits.** The link preview is static: a share shows "SpoonDrop", not
the creator, because the page is built in the browser and a preview does not
wait. And `/@*` is not in the AASA, so the link opens a browser even on a
phone with the app installed.

---

## Weekly planner — "Build my week"

The planner used to be filled one dish at a time. It now takes a sentence —
"high protein, nothing over 30 minutes, no fish" — plus which meals of the day
to fill, and builds the week out of recipes the user already has.

**The model picks; it never invents.** `lib/planner.ts` assembles a numbered
list and the model answers with numbers. It cannot write a recipe, cannot reach
past the list, and cannot put something paid on Tuesday — nothing paid is ever
offered. Every index, day and slot that comes back is checked against what went
out, and a bad entry is dropped rather than rendered.

**Where the recipes come from is a switch, not a rule.** `buildRecipePool()`
has always been the cookbook *plus every free creator recipe* — around 88 of
them — and at that size the 150 cap never bites, so ordering the cookbook first
gives it no actual preference. So the card carries **"Only my cookbook"**:

| Switch | Pool | What the model is told |
|---|---|---|
| off (default) | cookbook + free catalogue | each line is marked `yours` or not; prefer theirs, reach for the catalogue only where the cookbook would have to repeat itself, and say so in the note |
| on | cookbook alone | the catalogue is simply not sent. Under two recipes it refuses and offers to turn the switch off |

Which recipes are "the cookbook" has to be passed in as a set of ids:
`buildRecipePool` merges and deduplicates, and afterwards a saved creator recipe
is indistinguishable from one that merely exists. `source === 'mine'` catches
only the user's own writing, not what they saved.

| Piece | Where | Notes |
|---|---|---|
| The card | `app/(tabs)/budget.tsx` | Slot chips, the cookbook switch, five shortcut chips, free text, one button. A shortcut writes its words into the field — what is sent is what is on screen |
| The call | `lib/planner.ts` → `buildAiPlan()` | Builds the pool, calls the gateway, maps indices back to recipes. Ingredients fetched once per distinct recipe, not once per meal |
| The op | `supabase/functions/ai-gateway` → `meal-plan` | One Gemini text call. No entry in `ai_daily_limit()`, so the default of 20 a day applies. ~2,200 prompt tokens for the 88-recipe catalogue |
| The four slots | `lib/mealSlots.ts` | Breakfast, lunch, dinner, snack. The client's copy; the edge function keeps its own and the check constraint makes a disagreement loud |
| Creator sets the meal | `components/MealSlotPicker.tsx` | Optional, in all four editors. Set → it is obeyed. Blank → the model infers from the name |
| Imports fill it in | `RECIPE_EXTRACTION_PROMPT` | Every import now returns `mealSlot`, validated client-side against the four |
| Days survive a restart | `supabase/meal_plan_day_slot.sql` | See below — they did not before |

**Three things about the data, measured on 2026-12-17 and not guesses.**

- **The catalogue is not a three-meals-a-day catalogue.** 88 free active
  recipes, skewed hard to dinner and dessert. Ticking all four slots is 28
  meals from that pool, so recipes repeat. The model is asked to say so in a
  `note`, which the card shows under the plan — the compromise is stated, not
  discovered on Wednesday. The note must never quote a recipe number: those are
  prompt indices and meant nothing to the reader, which is exactly what the
  first live note did.
- **Every protein figure is a guess.** 77 of the 89 free active recipes carry
  nutrition and all 77 are `estimated: true` (re-counted 2026-12-29; the
  catalogue gained one recipe and no new figures). The prompt is told, so
  "high protein" prefers the creator-set `high-protein` tag (29 recipes) first
  and the estimates second. Of the twelve without a block, seven have no
  calorie figure at all and five had one with no flag — see
  `backfill_unflagged_nutrition.sql`.
- **Some tags are wrong.** Six recipes are tagged `vegetarian` while naming
  shellfish or fish — "Lemon Garlic Lobster Tail" among them. The prompt is
  told to believe the name over the tag and to mention it. Fixing the tags
  themselves is a separate job nobody has done.

**The planner forgot which day it was.** `meal_plan_items` stored `recipe`,
`done` and `sort` and nothing else, so dragging Thursday's dinner to Saturday
never survived a restart — the board re-derived the day from list position
(`index % 7`) and it looked identical. Found while building this, because three
meals a day makes it catastrophic rather than invisible: Monday's breakfast,
lunch and dinner reappear on Monday, Tuesday and Wednesday.
`supabase/meal_plan_day_slot.sql` adds `day` and `meal_slot`; `lib/mealPlan.tsx`
reads and writes both tolerantly, so a bundle that is out ahead of the
migration still saves its plan, just without days.

---

## Importing a recipe — what the review screen shows

`app/cookbook/import.tsx` (private cookbook) and `app/creator/import.tsx`
(public catalogue) both end at a review step built from `RecipeEditor` and
`components/NutritionFields.tsx`. Two things there were wrong until
2026-12-29, and both were visible on the screen the whole time.

**The nutrition block opened half filled.** The extraction prompt asked for
`"calories": <estimated calories per serving>` and nothing else, so the review
step showed one number and three macros on zero — which reads as a dish with
no protein. Tapping ✨ Estimate then ran `estimate-nutrition`, which derives
the figures from the ingredient list, and all four changed at once: 220 kcal
became 274. The first figure was never real; the prompt had asked the model to
guess it from the dish's name.

The worse half was invisible. Nothing in that path set `estimated`, so a
recipe saved without tapping Estimate went out with `calories` set and
`nutrition` absent — and `caloriesLabel()` prints a bare "220 cal" with no
tilde when the flag is missing. A model's guess, shown as a measurement, on a
public creator profile. The whole point of that flag.

| Piece | Where | Notes |
|---|---|---|
| The prompts ask for all four | `RECIPE_EXTRACTION_PROMPT`, `VISION_PROMPT` | `calories`, `protein`, `carbs`, `fat` as **top-level siblings**, with the same derivation rules `NUTRITION_PROMPT` uses |
| Why siblings, not a `nutrition` object | same | Bundles on runtime 1.0.0 never get an OTA and read `calories` only. Three fields they ignore change nothing for them; a nested object they would have passed straight to the save, unflagged |
| All four, or none | `lib/openai.ts` → `withNutrition()` | Runs inside `parseRecipeJson`, so every import path gets it. Calories without a macro, or a zero, is treated as absent — the person estimates instead of seeing a half-filled block |
| Always flagged | same | `estimated: true` + `estimated_at`. `NutritionFields` clears it the moment a person types in a field |
| `Number(null)` is 0 | same | So is `Number([])` and `Number(false)`. A naive coercion turned `{"calories": null}` into a flagged 0/0/0/0 block — a recipe claiming no calories, worse than the bug being fixed. Only a number or a numeric string counts |

**A photographed recipe lost its picture after a day.** The cookbook import
saved ImagePicker's own URI as the recipe's image — a `file://` path in the
app's cache directory. It renders while that cache survives and never renders
on another device, and no screen has an `onError` fallback, so a dead path is
a grey box. `lib/storage.ts` has carried the warning in a comment since it was
written ("never a device-local file:// path"), and `app/creator/import.tsx`
has called `uploadBase64Image` all along — only the user-facing import did
not. It now uploads the photo while the base64 is still in memory, awaited
rather than backgrounded because Save is reachable the moment the review
opens, and `imageToSave()` refuses to write a device path whatever happens.
`fix_device_local_images.sql` is the rows already saved; the bytes they point
at are gone, so the stock photo is all there is to offer.

**The "where should this go?" question rendered as two empty pills.** A creator
sees the cookbook import as well as the Studio's own, and the two write to
different places, so the screen asks which. That selector sat *inside* the
action row, which is `flexDirection: 'row'`. With no `flex` of its own it
collapsed to the narrowest width the row would grant it, so the two cards
appeared between "Try Another" and "Save to Cookbook" as a pair of unlabelled
pills — a question with no readable text. It is its own block above the
buttons now.

---

## Database: what is actually live

`supabase/` holds 73 SQL files and **the filename tells you nothing about
whether it has been run.** Two of these were assumed live for weeks and only
checked in December. Verify before relying on any of them.

| What | File | Confirm it is live |
|---|---|---|
| Schema (source of truth) | `reset_and_rebuild.sql` | Rebuilt 2026-07-27. `supabase/migrations/` is historical and inconsistent — do not trust it |
| Self-grant hole closed (SD-01) | `revoke_self_grants.sql` | `select has_function_privilege('authenticated','public.grant_platform_entitlement(text,int)','execute')` → must be **false**. ✅ verified 2026-12-09 |
| Purchases survive deletion | `purchases_survive_deletion.sql` | ✅ verified 2026-12-14: snapshot column present, FK is 'n' (set null) |
| Expired access is revoked | `expire_entitlements.sql` | ✅ run 2026-12-10, plus hourly `pg_cron` job `spoondrop-expire-entitlements` |
| One platform entitlement per account | `one_entitlement_per_scope.sql` | ✅ run 2026-12-10. Index `entitlements_one_per_scope` |
| Dashboard v2 | `monitoring_v2.sql` | ✅ run 2026-12-09. `admin_health_v2()`; the app falls back to `admin_health()` |
| Admin creator tools | `admin_creator_tools.sql` | ✅ run 2026-12-10 |
| Payout clearing | `payout_clearing.sql` | ✅ run 2026-12-10 |
| Creator-safe deletion | `delete_account_creator_safe.sql` | ✅ run 2026-12-14. `select pg_get_function_result('public.delete_account'::regproc)` → **jsonb** |
| Recipe takedown without deletion | `recipe_active.sql` | `is_active` column on recipes |
| Paid content gate | `get_recipe_full.sql` | Server-side; the client gate alone is not the gate |
| A like is not a favourite | `recipe_likes.sql` | ✅ run 2026-12-27, re-verified 2026-12-29: `recipe_likes` selectable, `recipe_engagement()` answers `{liked, saved, cooked, favorited}`. `favorited` stays in the answer so a bundle without the OTA behaves exactly as before |
| Which meal a recipe is | `recipe_meal_slot.sql` | ✅ run 2026-12-26, re-verified 2026-12-29: `meal_slot` readable on `recipes` and `my_recipes`. Deliberately NOT in `RECIPE_LIST_COLUMNS`: `lib/planner.ts` asks for it separately |
| The planner remembers the day | `meal_plan_day_slot.sql` | ✅ run 2026-12-26, re-verified 2026-12-29: `day` and `meal_slot` selectable on `meal_plan_items`. Without it the day a meal sits on was lost on every restart — a bug that predated the AI planner |
| Five unflagged calorie figures | `backfill_unflagged_nutrition.sql` | ✅ run 2026-12-29, verified: all five carry four figures and `estimated: true`, and the count of active recipes with an unflagged calorie figure is **0**. Guarded on `nutrition is null`, so re-running cannot overwrite a hand-entered figure |
| Device paths as recipe images | `fix_device_local_images.sql` | ✅ run 2026-12-29, verified: `cookbook_left` and `catalogue_left` both **0**. It caught **two rows belonging to one person** — the owner's own imports, so no real user ever saw it. The catalogue half found nothing, which confirms the creator import always uploaded |
| One handle, one creator | `unique_creator_handle.sql` | ✅ run 2026-12-16. Excludes `''` as well as null, because runtime 1.0.0 clients store a blank handle as the empty string forever. `select indexdef from pg_indexes where indexname = 'profiles_username_unique'` |

**A thing to know before adding a column to `recipes`:** `select` was revoked
wholesale by `lock_recipe_content.sql` and is granted column by column since. A
query naming an ungranted column fails **entirely**, taking every other column
with it — so a new column is invisible until it is granted, and adding one to a
shared column list blanks every recipe list in the app.

### Making somebody an admin

There is no function and no button for it, deliberately: an admin who can
mint admins is the standard way an account takeover becomes a permanent one.
`harden_profiles.sql` closed exactly that path when it was open. It takes
database access, which is a far higher bar than a stolen app login.

```sql
update public.profiles
set role = 'admin'
where id = (select id from auth.users
            where lower(email) = lower('someone@example.com'));
```

The account must exist first. A trigger (`sync_creator_entitlement`) then
grants it comped Premium for 100 years, and it gains the Studio tab, the
admin dashboard and higher import limits. It does **not** appear in creator
search: `is_creator` is `role = 'creator'` alone.

**Changing an admin's email** is done in the app, not the Supabase dashboard:
Supabase confirms the change at the new address, which proves the mailbox
works before an admin account depends on it. Afterwards `profiles.email` must
be pulled across by hand — `handle_new_user()` writes it once at signup and
nothing keeps it in step:

```sql
update public.profiles p set email = u.email
from auth.users u where u.id = p.id and p.email is distinct from u.email;
```

---

## Money

| Product | Price | Notes |
|---|---|---|
| `spoondrop_premium_monthly` | $2.99/mo | **3 months free** for new subscribers until 2027-03-01 |
| `spoondrop_premium_yearly` | $29.99/yr | No introductory offer |
| `recipe_credit_099` … `_999` | $0.99–$9.99 | Consumables. The retired `recipe_unlock_*` ids must never be reused |
| `creator_sub_299` … `_1499` | $2.99–$14.99/mo | One creator each |

Split: Apple takes 15% (Small Business Program), the platform 25% of the
remainder, the creator keeps 75%. $4.99 → $0.75 → $4.24 → $1.06 → **$3.18**.

Payouts are manual. `run_payouts('YYYY-MM-01')` in the SQL editor closes a
month; the admin dashboard records that it was paid. Stripe Connect is
deliberately unbuilt — the trigger to build it is a creator approaching $600
a year, which is when tax forms start, not when transfers get tedious.

---

## Where the truth lives

| Question | Answer |
|---|---|
| What exists and where | here |
| Why it is built that way | the comment at the top of that file |
| What is broken or undecided | `LAUNCH_CHECKLIST.md` |
| What the security audit found | `SECURITY_AUDIT.md` |
| How to submit a release | `store/submit-1.0.1.md` |
| Why the website is shaped that way | `website/README.md` |

---

## Push notifications — priced, not built (2026-12-29)

Deliberately deferred. The cost is not the code; it is that **push cannot ship
over the air**, and that is the whole point of this note — so nobody re-opens
the question and re-discovers it.

**Why no OTA.** `expo-notifications` is a native module and is not in the
installed binary — `package.json` has no notification dependency and there is
no push code anywhere in `app/`, `lib/` or `supabase/`. Worse than merely not
working: `runtimeVersion` is `{ policy: 'appVersion' }` and `version` is
`1.0.1`, so a bundle importing the module keeps runtime `1.0.1` and **is
delivered to the very binaries that lack it**. The app then crashes at launch
for everyone. Shipping push means bumping `version` to `1.0.2`, an EAS Build,
and App Store review — and the 1.0.1 installs stop receiving OTAs the moment
the channel splits, until each person updates from the App Store.

**What Expo requires** (docs read 2026-12-29; note the versioned URL for v54
now serves the v58 reference, so treat version-specific details as unverified
for SDK 54):

- "A development build is required to use push notifications." Remote push has
  not worked in Expo Go since SDK 53. Local notifications still do.
- iOS: a paid Apple Developer account, and an APNs key generated through
  `eas credentials`. The config plugin adds the APNs entitlement itself
  (`enableRemoteNotifications`, default true) — there is no manual Xcode
  capability step in the docs.
- Token: `getExpoPushTokenAsync({ projectId })`. It rejects with
  `ERR_NOTIFICATIONS_NO_EXPERIENCE_ID` if no project id is resolvable, and the
  docs recommend passing it explicitly rather than relying on the build.
- Permission: `getPermissionsAsync()` then `requestPermissionsAsync()`. Read
  `ios.status`, not the root `status`. No Info.plist usage description needed.
- Sending: `POST https://exp.host/--/api/v2/push/send`, no auth required by
  default (an access token can be enforced from the Expo dashboard). One
  message or an array of **up to 100**, same project, payload ≤ 4 KiB, 600
  notifications/second/project.
- Receipts: `POST https://exp.host/--/api/v2/push/getReceipts`, ≤ 1000 ids,
  checked ~15 minutes after sending, cleared after 24 hours. A
  `DeviceNotRegistered` receipt means stop sending to that token — without
  reading receipts the token table rots silently.

**Also in the way:** the EAS submit API key belongs to the old Apple team
(see Known gaps), so the binary would go up through Transporter.

**The notification set, when it is built.** Grounded in tables that already
exist, not wishes:

| Notification | Source | Why it earns a slot |
|---|---|---|
| A creator you follow posted a recipe | `creator_subscribers` + new `recipes` row | The follow graph and its UI already exist on `app/creator/[handle].tsx`. A creator posts a few times a week, so the volume is self-limiting |
| Tonight's dinner | `meal_plan_items.day` | Only works now that `meal_plan_day_slot.sql` is live. Once a day, only when a plan exists, and it carries the cook time and what is missing from the shopping list |
| Someone bought your recipe | `purchases` | Creators check earnings obsessively; this is the one they would turn on first |
| A new follower | `creator_subscribers` | Cheap, welcome, rare |
| Your payout is on its way | `run_payouts` | Monthly, and it is money |

Deliberately **not** on the list: one notification per like (batch it daily or
not at all), "you haven't cooked in three days" (guilt, and it teaches people
to switch notifications off), and shopping reminders (the app cannot know when
somebody is in a shop).

**What can be built without a review.** An in-app activity area — the same
five events, read from the same tables, shown as a list with an unread count
on the tab. No native module, no new permission, so it goes out as an OTA. It
does not reach somebody who has closed the app, which is exactly what push is
for, but it is the whole feature minus the delivery — and the delivery can be
bolted on later without rewriting any of it. Not built; not approved.

---

## Known gaps

- **No channel to reach a user.** No push notifications, and no product email:
  Resend carries authentication mail only (see Email above), nothing we can
  write. When a creator leaves, their paying members can only be told by the
  creator. Push is priced out in the section above — it needs a new binary and
  an App Store review, so it is not an OTA away.
- ~~29 recipes point at expired Instagram image URLs.~~ Checked 2026-12-14:
  all 105 recipe images are in our own storage, none point outside it.
- **The EAS submit API key belongs to the old Apple team.** `eas submit`
  fails; uploads go through Apple's Transporter until it is replaced.
- **`ALLOW_SANDBOX_PURCHASES` only half works.** It gates `verify-purchase`;
  `revenuecat-webhook` writes the entitlement regardless. Left as is — only a
  TestFlight or development build can make a sandbox purchase.
- **No staging database.** Everything is run against production, with a
  look-before-you-write query ahead of anything destructive.
