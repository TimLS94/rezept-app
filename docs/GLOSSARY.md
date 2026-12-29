# Glossary

**Every capability that exists, and the file that owns it.** Look here before
building: the thing is probably already there, under a name you did not think
to search for.

Three documents, three jobs. Do not merge them.

| | |
|---|---|
| `docs/MAP.md` | **Orientation.** What the system is, which SQL is live, the money, the gaps. Read first |
| `docs/GLOSSARY.md` | **Inventory.** This file. Every capability, alphabetical within its area |
| `git log` | **History.** Why each change happened, in order. Never copied here — a copy is stale the next day |

Entries say *what* and *where*. The *why* is in the comment at the top of the
file named, and every one of them has a real one.

---

## Discovering

| What | Where | Notes |
|---|---|---|
| Tonight's suggestion | `app/(tabs)/home.tsx`, `lib/matching.ts` | A legible score over answers the user actually gave — it refuses to produce one from nothing |
| Swipe stack | `app/(tabs)/discover.tsx` | Right keeps, left skips, tapping the photo opens. The hint plays on every focus |
| Already swiped | `lib/seen.ts` | Device-local, so a skipped recipe does not come back next visit |
| Search | `app/search.tsx` | Two sides: recipes, and creators. Creators without a name are filtered out |
| What others cooked | `lib/popular.ts` | SECURITY DEFINER over `cook_log`; counts people, not entries |
| Engagement counts | `lib/engagement.ts`, `components/EngagementRow.tsx` | Cooks, likes, saves. Likes show on a creator's page and on a recipe (`showLikes`), never on a card you scroll past |
| Keeping the counts current | `useFocusEffect` on recipe, creator, Discover and Search; `invalidateCookCounts()` inside `logCook` | They loaded once per mount and never moved again — cook mode is pushed *over* the recipe, and Discover is a tab that never unmounts |
| Like a recipe | `lib/likes.ts`, `supabase/recipe_likes.sql` | Public, Instagram-shaped, creator recipes only. The heart beside the creator on `app/recipe/[id].tsx`. Optimistic, including the count |
| Gesture hints | `lib/hints.ts` | Keyed and shown once, except Discover's, which is deliberate |

## Cooking

| What | Where | Notes |
|---|---|---|
| Cook mode | `app/cook/[id].tsx`, `lib/cookable.ts` | One entry point for four kinds of recipe: seed catalogue, own cookbook, creator recipe, purchase |
| Step timers | inside cook mode | Per step, where the recipe carries one |
| Cooked counter | `lib/cookStats.ts` | Device-local, drives the awards |
| Serving scaling | `lib/servings.ts`, `components/ServingsStepper.tsx` | Per-recipe override, device-local |
| Household portions | `lib/family.ts`, `components/FamilyMembers.tsx` | Sums members' multipliers — a child counts as half |
| Nutrition | `lib/nutrition.ts`, `components/NutritionStrip.tsx`, `MacroRing.tsx` | The `estimated` flag is load-bearing: a guess shown as a fact is the failure mode. `caloriesLabel()` drops the tilde without it |
| What you ate | `lib/nutritionLog.ts`, `app/profile/nutrition-log.tsx` | Built from `cook_log` only — never from what was merely planned |
| Daily targets | `app/profile/nutrition.tsx` | |
| Cooking history | `app/profile/history.tsx` | |
| Awards | `app/profile/rewards.tsx` | Badges and the distance to the next |

## Planning and shopping

| What | Where | Notes |
|---|---|---|
| Weekly planner | `app/(tabs)/budget.tsx`, `lib/mealPlan.tsx`, `lib/planner.ts`, `components/WeekPlanBoard.tsx` | File is called budget for historical reasons; `FEATURES.budget` is **off** |
| Build a week from a sentence | `lib/planner.ts` → `buildAiPlan()`, `ai-gateway` op `meal-plan` | The model picks numbers out of a list we send. It cannot invent a recipe and never sees a paid one |
| Where the planner may look | the "Only my cookbook" switch, `AiPlanOptions.cookbookOnly` | Off: cookbook preferred, catalogue fills the gaps. On: cookbook alone, and it refuses under two recipes rather than repeating one seven times |
| Meal of the day | `lib/mealSlots.ts` | Breakfast, lunch, dinner, snack. `asMealSlot()` is the only way a value gets in — nothing else is trusted |
| Set the meal on a recipe | `components/MealSlotPicker.tsx` | Optional. In the creator upload, creator edit, creator import and cookbook editors |
| Which meal, read back | `lib/planner.ts` → `fetchMealSlots()` | Its own query on purpose: `meal_slot` is not in `RECIPE_LIST_COLUMNS`, and a failure here is an absence, not an error |
| The plan's own caveat | the `note` the model returns | Shown under the plan. "Only three breakfasts in your cookbook, so two come round twice" |
| Which week a thing belongs to | `lib/week.ts` | Shared, so planner and discovery agree |
| Which day a meal sits on | `meal_plan_items.day`, `supabase/meal_plan_day_slot.sql` | It was not stored at all until 2026-12-17; the board inferred it from list position and a drag never survived a restart |
| Shopping list | `app/(tabs)/shopping.tsx`, `lib/shopping.ts` | By category or by recipe; quantities combine across recipes |
| Item icons | `lib/foodIcons.ts` | Per item, not per category |
| Hand the list to a shop | `lib/instacart.ts`, `supabase/functions/instacart-list` | Built, **no API key**, gated behind `FEATURES.partnerCheckout` |

## Your own recipes

| What | Where | Notes |
|---|---|---|
| Cookbook | `app/(tabs)/cookbook.tsx`, `lib/myRecipes.ts` | Saved, bought and imported, each behaving differently |
| Collections | `lib/collections.ts`, `app/cookbook/collection/[id].tsx` | A name, an icon, a list of ids. Deleting one keeps the recipes |
| Write one by hand | `app/cookbook/new.tsx` | No AI, no import, no Premium |
| Import one | `app/cookbook/import.tsx`, `lib/importQuota.ts` | Screenshot, photo or pasted text. Two quota buckets, because a scraper call costs more than an AI call |
| Nutrition on an import | `lib/openai.ts` → `withNutrition()` | All four figures or none, always `estimated: true`. The extraction returned calories alone until 2026-12-29 |
| The picture on an import | `lib/storage.ts` → `uploadBase64Image()`, `imageToSave()` | Uploaded at import. A `file://` path is never written — it rots with the cache and renders nowhere else |
| Cookbook or creator profile | `app/cookbook/import.tsx`, `styles.targetBlock` | A creator sees both targets. Its own block above the buttons — inside the action row it collapsed to two unlabelled pills |
| Adapt a creator's recipe | `supabase/cookbook_edits.sql` | Your amounts and notes; their original untouched |
| Favourites | `lib/favorites.tsx`, `app/favorites.tsx` | **Private.** Your own shelf, with collections, and a full jsonb snapshot so it survives its author. Not a like — its icon is a bookmark and its count is never published |
| Share a recipe out | `lib/share.ts`, `app/s/[token].tsx`, `supabase/functions/share` | Two payloads: a link for creator recipes, the text for your own |
| Share into the app | `app/shareintent.tsx`, `app/+native-intent.ts`, `lib/shareHandler.ts` | Deep links are handled before route matching; the two paths are separate on purpose |

## Fridge

| What | Where | Notes |
|---|---|---|
| Scan | `app/fridge.tsx`, `lib/fridge.ts` | Up to three photos in one call, so the same carton is not counted twice |
| Three shelves | same | Creators, your cookbook, AI ideas. Generated on opening the shelf, stored with the scan |
| Quota | `lib/fridge.ts` | 3 per rolling 7 days, enforced in the database. Correcting the list is free |

## Creator

| What | Where | Notes |
|---|---|---|
| Public page | `app/creator/[handle].tsx` | Stats, membership, social links (which open — they did not until 2026-12-14) |
| Public page on the web | `website/creator.html`, `website/_redirects` | `spoondrop.app/@handle`. No account needed to read it; no file is generated per creator |
| Handle rules | `lib/creatorProfile.ts` | `handleProblem()`, `normalizeHandle()`, `creatorPageUrl()`. Required before a profile saves |
| Profile editor | `app/creator/profile.tsx`, `lib/creatorProfile.ts` | Name, handle, bio, avatar, the three links, both prices |
| Studio | `app/(tabs)/creator.tsx` | Live/Hidden per recipe, drafts prepared by an admin are flagged |
| Write a recipe | `app/creator/upload.tsx`, `components/RecipeEditor.tsx` | |
| Import a recipe | `app/creator/import.tsx` | Instagram link (creators only, `FEATURES.creatorInstagramImport`), video, screenshots, text |
| Edit a published recipe | `app/creator/edit/[id].tsx` | |
| Apply to be one | `app/become-creator.tsx`, `lib/creatorApplications.ts` | Queue in the admin dashboard. **Never run end to end** |
| Promote somebody directly | `lib/adminCreators.ts`, `supabase/admin_creator_tools.sql` | For creators who never applied |
| Draft a recipe for a creator | same | Arrives hidden, free, unpriced. The admin account cannot publish it |
| Earnings | `app/creator/earnings.tsx` | Estimate while the month is open |
| Memberships you hold | `lib/memberships.ts` | What you pay for, and where to cancel it |

## Money

| What | Where | Notes |
|---|---|---|
| Prices and tiers | `lib/pricing.ts` | Single source for every product id and price |
| Paywall | `components/Paywall.tsx` | Reads the introductory offer from the store; eligibility asked for separately |
| Purchases | `lib/purchases.ts` | RevenueCat SDK. Configured when a price must be rendered — a guest gets an anonymous id |
| Verify a purchase | `supabase/functions/verify-purchase` | Asks RevenueCat what was really bought |
| Store events | `supabase/functions/revenuecat-webhook` | Renewals, expiries, refunds. `verify_jwt = false` |
| Payout calculation | `supabase/payout_run.sql` | `run_payouts('YYYY-MM-01')`, manual, monthly |
| Payout clearing | `supabase/payout_clearing.sql`, admin dashboard | Mark paid with a reference. Close to irreversible |
| Stripe Connect | `lib/payouts.ts`, `supabase/functions/stripe-connect` | Built, **key not set**, reports `not_configured` rather than failing |

## Account and data

| What | Where | Notes |
|---|---|---|
| Sign in | `app/login.tsx`, `lib/auth.tsx` | Email, Google, Sign in with Apple. Guests may use the app without one |
| Forgot your password | `app/reset-password.tsx` | `resetPasswordForEmail` → code or link → **sets a new password**. It used to only sign you in and leave the old one |
| Sign in without a password | `app/login.tsx` (`mode='code'`) | Still there: a Google or Apple account has no password to reset |
| Password rules | `lib/password.ts` | Shared by Settings and the reset screen, so the two cannot disagree |
| Onboarding | `app/onboarding.tsx` | Seven questions, once, all skippable |
| Preferences | `app/preferences.tsx`, `lib/preferences.ts` | Editing what onboarding asked |
| Profile reading | `lib/profile.ts` | `profiles` grants only the columns a stranger may see |
| Profile stats | `lib/profileStats.ts` | Counted, never estimated |
| Reaching a user who closed the app | — | **Does not exist.** No push, no product email. Push is priced in `docs/MAP.md`: native module, new binary, App Store review — not an OTA |
| Email and password | `app/settings.tsx`, `website/auth-callback.html` | A change is confirmed by a 6-digit code or the link, either one. Secure email change asks **both** addresses, each with its own code |
| Export your data | `lib/dataExport.ts`, `supabase/export_my_data.sql` | A file you can keep, no need to ask |
| Delete your account | `supabase/delete_account_creator_safe.sql` | Refuses while a payout is pending; tells a creator what it costs their members |
| Consent | `lib/consent.ts` | Two separate questions, because US law treats them separately |
| Permissions | `lib/permissions.ts` | Every refusal names the fix and where to apply it |

## Trust and safety

| What | Where | Notes |
|---|---|---|
| Report a recipe | `lib/reports.ts`, `supabase/content_reports.sql` | Guideline 1.2. The terms put 48 hours on answering |
| Take down without deleting | `supabase/recipe_active.sql` | `is_active`; buyers keep what they bought |
| Allergy warnings | preferences + recipe screen | Matched against the ingredient list, which is why vague ingredients are a real problem |
| Paid content gate | `supabase/get_recipe_full.sql` | Server-side. The client gate alone is not the gate |

## Infrastructure

| What | Where | Notes |
|---|---|---|
| AI gateway | `lib/aiGateway.ts`, `supabase/functions/ai-gateway` | Gemini 2.5 Flash; Groq Llama 3.3 as text-only fallback. Per-op timeouts and daily limits |
| Legacy AI client | `lib/openai.ts` | Header still claims an OpenAI leg; no key was ever configured |
| Crash reporting | `lib/errorLog.ts`, `components/ErrorBoundary.tsx`, `supabase/app_errors.sql` | There was none before this |
| Error codes | `lib/errorCodes.ts` | A code the user can quote, instead of a vendor's message |
| Service notices | `components/ServiceNotice.tsx` | |
| Image upload | `lib/storage.ts` | `uploadImageFromUrl` copies a remote image in — use it, or the picture expires |
| Admin dashboard | `app/admin.tsx`, `supabase/monitoring_v2.sql` | Paid vs comped vs stale, production vs sandbox vs unverified |
| Health alerts | `supabase/alerts.sql`, `supabase/functions/alerts` | Hourly, via pg_cron |
| Entitlement sweep | `supabase/expire_entitlements.sql` | Hourly pg_cron job; without it an expired subscription keeps full access |
| OTA updates | `eas.json`, `app.json` | Runtime follows `version`. 1.0.1 is the store version, so updates reach real users |
| Theme and fonts | `lib/theme.ts`, `lib/applyGlobalFont.ts` | Anton for display, Poppins for body. ~500 colour literals are written into screens, so the tokens alone will not flip a dark theme |

---

## Not built

Things somebody will reach for and not find:

- **Any way to contact a user.** No push, no outbound email. This is why a
  creator leaving has to tell their own members.
- **A staging database.** Everything runs against production.
- **Automated payouts.** Deliberate until a creator approaches $600 a year.
- **Budget planning.** `FEATURES.budget` is off; the Planner is a pure plan.
- **Retailer checkout.** Built, waiting on an Instacart key.
- **Public recipe uploads.** Creator and admin only.
