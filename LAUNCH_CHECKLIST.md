# SpoonDrop Launch Checklist

## Version 1.0.0 — Initial Release

Status verified against the live project on 2026-08-06.

---

## 📊 What the numbers actually were — measured 2026-12-09

The dashboard read "13 premium active" and "$7.98 gross taken". Both were
true and neither meant what it looked like. Written down because every figure
below cost a query to establish, and the next person to look at that screen
should not have to establish them again.

**One production purchase, and it is not a customer.** `info@timeoutsociety.com`
signed up on 2026-12-08 at 16:05 and bought twice within five minutes:
`creator_sub_499` at $4.99 and `spoondrop_premium_monthly` at $2.99. That is
the $7.98, and it is the only production money in the database. Both events
carry a Supabase user id as their only RevenueCat alias — no
`$RCAnonymousID` — so the buyer was signed in.

But the account belongs with the creator `karleytosociety@gmail.com`
(confirmed 2026-12-10): the creator bought their own membership to see
whether the flow worked. **So there is no demand in this number.** It proves
the purchase path end to end — store, RevenueCat, webhook, entitlement,
attribution — and nothing about anybody wanting the product. Measuring next
month's growth against $7.98 would be measuring against a test, which is the
kind of error that propagates silently because nobody re-examines a baseline.

Paying it out would move money in a circle at a loss: Karley is down $4.99,
Apple keeps $0.75, the payout returns $3.18, and the platform keeps $1.06.
Mark the December row paid with a reference saying it was a test and that
nothing was transferred, so the trail stays honest and the first real run
starts clean.

**The other $211 is not money.** `purchase_events` held 43 sandbox rows,
including 34 RENEWALs worth $181.22: a sandbox month lasts minutes, so a
single test subscription renews daily and compounds. `revenuecat-webhook`
never looks at `environment`, so they sit in the same table as real takings.
A further 6 rows ($7.94, all 2026-11-08, five of them from the test account
`schaefert61@gmail.com`) carry no environment at all, because
`verify-purchase` and `buy_recipe()` write `RECIPE_PURCHASE` directly and
store no webhook payload.

**The 13 were three different things:** 1 paying, 3 creators comped by
`creator_premium_and_instagram_cap.sql` (`store = 'creator'`), and 9 expired
rows still marked `active`. Nothing sweeps that column — `sync-entitlements`
expires a row only for the one account it is running for, when that account
next opens the app.

`supabase/monitoring_v2.sql` reports all of this separately now. Run against
production 2026-12-09.

### Creators are paid by hand until one approaches $600 a year

`supabase/payout_clearing.sql` plus the Payouts section of the admin
dashboard: close a month with `run_payouts()` in the SQL editor, send the
money however you send money, record the reference in the app. No Stripe
Connect, no balance to top up, and nothing for a creator to upload before
they can be paid — an identity-document wall is the wrong first impression
for people who were invited personally.

**The trigger for moving to Stripe Connect is tax paperwork, not tedium.** A
New York LLC paying a US person $600 or more in a calendar year needs a W-9
on file and issues a 1099-NEC; a non-US person needs a W-8BEN. Handling that
is most of what Connect is actually for. Watch the yearly total per creator,
not the number of transfers.

Still unresolved either way, and it is a business decision rather than a
code one: Apple pays out 30–45 days after a month closes, so paying a creator
on the 1st means paying out of pocket and waiting to be reimbursed. Decide
whether you front it or pay on receipt, and tell creators plainly which.

### Two upload warnings, both expected — seen again 2026-12-10

**ITMS-90076, Potential Loss of Keychain Access.** The application identifier
changed from `VUNC3SZN95.com.spoondrop.app` to `886W9YK4YX.com.spoondrop.app`
— that is the transfer, and every build from here on will say it. Harmless
here because nothing is stored in the keychain: Supabase sessions exceed
SecureStore's 2KB limit, so [lib/supabase.ts](lib/supabase.ts) uses
AsyncStorage instead. `expo-secure-store` is still a dependency and still
unused; worth removing in a future native build.

**ITMS-90725, SDK version.** Built with the iOS 26.0 SDK. **From April 2027
Apple refuses uploads built with anything older than the iOS 27 SDK.** That
is a hard cutoff, not a recommendation: when it arrives, nothing can be
shipped — no update, no hotfix — until Expo ships an SDK built against
Xcode 27 and this project upgrades to it. Expo SDK upgrades have taken a
weekend here before. Plan it for early 2027 rather than discovering it on the
day a fix is urgent.

### Sign in with Apple after the transfer — deliberately not migrated

Seven accounts use Sign in with Apple. Five were created on 2026-12-08, after
the transfer to Lion Lane LLC was accepted on 2026-12-05, and are unaffected.
Two predate it: `ykdf9y5rnk@privaterelay.appleid.com` (2026-11-07) and
`4rzcb9whwf@privaterelay.appleid.com` (2026-11-08).

Both were created **before the app was public** — release was 2026-11-15 — so
neither can belong to a member of the public, and `4rzcb9whwf` is the account
that tested a $0.99 recipe purchase in the same pre-launch session as the
test-account purchases above.

The transfer identifiers Apple issues under `scope=user.migration` stop being
available roughly **2026-02-03**, 60 days after acceptance. Letting that lapse
is the decision, not an oversight. If a pre-2026-12-05 Apple account ever does
turn out to be a real person, they cannot be recovered after that date — they
will silently get a second account on next sign-in.

### `ALLOW_SANDBOX_PURCHASES` is on

43 sandbox events in the production table say so. That is correct while a
build is in review and wrong the rest of the time — see the existing entry
further down, which has always said the obvious order is the wrong one.

---

## 🔭 Known gap — for 1.1

### Creator subscriptions pay the creator nothing

`revenuecat-webhook` inserts into `purchase_events` without `creator_id`
([index.ts:46](supabase/functions/revenuecat-webhook/index.ts#L46)) — the
column is simply absent from the insert, so it is NULL on every subscription
event.

`run_payouts()` reads that column to decide who earned what: rows with
`creator_id is null` become platform-pool revenue (line 69), and a creator's
direct earnings come from rows where it is set (line 91). With it never set,
**every creator membership is counted as platform revenue**, and
`pool_share_bps = 0` means the pool is not distributed. The creator is
calculated as owed $0.00 and `payouts_pending` stays at 0 — not because
nothing is owed, but because nothing was attributed.

Live consequence: the $4.99 membership bought on 2026-12-08 should pay its
creator $3.18/month ($4.99 less Apple's 15%, less the platform's 25%). It
will pay $0.00.

Single-recipe sales are **not** affected: `verify-purchase`
([index.ts:262](supabase/functions/verify-purchase/index.ts#L262)) and
`buy_recipe()` ([creator_pricing.sql:191](supabase/creator_pricing.sql#L191))
both set `creator_id` correctly. The gap is the webhook path only.

→ Fix: resolve the creator from the `creator_sub_*` product and write
  `creator_id` on insert; backfill the existing row before the next
  `run_payouts()` closes a month around it.

### A refunded recipe credit blocks the next purchase at that tier

verify-purchase settles a recipe unlock by counting: the store says how many
times the tier was bought, recipe_purchases says how many were spent, and one
more bought than spent pays for this one. Verified working on 2026-11-08 —
three purchases at $0.99 and two at $1.99 on one account, which is what the
move to consumables was for.

A refund breaks the symmetry. Apple's count drops, ours does not, so the
customer's next purchase at that tier is refused with `no_unspent_purchase`
until they have bought one more than they hold. They paid, and the app tells
them nothing useful.

Not blocking for 1.0: it needs a refund to happen first, and nobody has bought
anything yet. For 1.1, handle REFUND / REFUND_REVERSED in revenuecat-webhook
and delete the matching recipe_purchases row — which also means deciding which
row, since the tier does not say which recipe was refunded. Probably the most
recent purchase at that price.

The symptom to recognise in support: "it says I already bought it, but I don't
have it", shortly after a refund.

### Six megabytes of fonts nobody ever sees

The `expo export` of 2026-11-08 carries 38 font files, 7.2 MB. The app loads
five of them. Poppins ships all 18 weights (3.0 MB) where four are used
(616 KB), and all 19 `@expo/vector-icons` sets ship where only Ionicons is
imported — MaterialCommunityIcons alone is 1.3 MB of nothing.

Both come from importing through the package index:

    import { Ionicons } from '@expo/vector-icons';
    import { Poppins_400Regular } from '@expo-google-fonts/poppins';

The index re-exports every variant as a `require()`d asset, and Metro cannot
tree-shake those. Importing the submodule directly (`@expo/vector-icons/Ionicons`,
and the per-weight path for Poppins) drops roughly 6 MB of the 45 MB download.

This cannot ship over the air — download size lives in the native binary, so it
needs a new build and a new submission. Not worth a review round on its own;
fold it into the next one. Measured from the export, not from the .ipa.

### Apple told RevenueCat nothing about refunds — fixed 2026-12-05

Both App Store Server Notification URLs sat empty, production and sandbox,
from launch until the day of the transfer.

RevenueCat is precise about who that hurts, and it is not the subscribers:
notifications are not required for most subscription updates, but "if you sell
consumables ... set up App Store Server Notifications so refunds update in
RevenueCat automatically. Without them, a refund might only appear after the
Customer opens the app again and purchases sync." SpoonDrop sells
`recipe_credit_*` as consumables, which is exactly the case named. The
notifications also gate Refund Control, which is how a refund becomes visible
at all — and an invisible refund is the first half of the credit bug above.

Nothing had gone wrong, because nobody had bought anything.

**The "Apply in App Store Connect" button did not work.** Pressed once, with
valid credentials; both fields still read "URL einrichten" afterwards. The URL
went in by hand from the "Apple Server Notification URL" field in the same
RevenueCat section, into both fields, as Version 2. The button reports no
failure — it looks like it worked, and only App Store Connect shows that it
did not. Check there, not in RevenueCat.

Still unproven: that an event actually arrives. That takes a real purchase;
RevenueCat's app page then shows a "Last received" timestamp.

## 🚨 Found during the 2.1(b) rejection — 2026-11-07

### A customer can buy one recipe per price tier. Ever.

**This breaks real customers on their second purchase. It is the most
serious thing on this list.**

The five recipe_unlock_* products are **non-consumables** in App Store
Connect. A non-consumable can be bought once per Apple ID, for good.
verify-purchase, though, settles each unlock by counting: the store says how
many times the tier was bought, the database says how many unlocks were
already spent at it, and one more purchase than spent pays for this one.

    first recipe at $2.99    purchases 1, spent 0  ->  granted
    second recipe at $2.99   purchases 1, spent 1  ->  no_unspent_purchase

So the second purchase at any tier is refused, Apple charges nothing because
it considers the product already owned, and the customer is told nothing
useful. Five recipes is the lifetime ceiling per account.

App Review will probably not hit it — a reviewer buys one product per tier,
and each of those is a first purchase. Customers hit it immediately.

The fix is five new products as **consumables**. A product's type cannot be
changed after it is created and neither can its id, so this means new ids
(recipe_credit_099 and so on), new packages in RevenueCat, and the tier list
in lib/pricing.ts pointed at them. In-app purchases can be submitted on their
own once the app is approved, so this costs no further app review.

- [ ] Create five consumables in App Store Connect: recipe_credit_099, _199,
      _299, _499, _999. Localisation, review notes and screenshots can be
      copied from the products they replace
- [ ] Wire them into the RevenueCat `recipes` offering, replacing the
      recipe_unlock_* products on the existing packages
- [x] ~~Point RECIPE_PRICE_TIERS at the new ids~~ done
- [x] ~~Widen the regex in verify-purchase~~ done — it takes both spellings
      so a build still serving the old offering is not refused
- [ ] Deploy verify-purchase, then publish an update
- [ ] Remove the old non-consumables from the submission and from sale
- [ ] Buy two recipes at the SAME price with one account. That is the case
      that was broken, and nobody has ever run it

### One creator membership per tier, at a time

Same shape, already noted in verify-purchase. A store subscription is active
once per account, so a customer who wants two creators that both charge $4.99
can only have one. Needs per-creator products, or one product with the
creator chosen server-side.

- [ ] Decide which, before a second creator sets the same price as the first

### Smaller things seen while looking

- [ ] A recipe titled "Test" is live in the catalogue
- [ ] 101 recipes are visible again, so the 27 with dead Instagram images are
      back. Worth a look before the reviewer sees them
- [ ] The `creator_subs` offering in RevenueCat has never been checked
      end to end. Five of the twelve products hang off it, and the `recipes`
      offering turned out to have a package wired to the wrong product

---

## 🔜 Open before submitting — as of 2026-10-24

The list below is current. Everything further down was written on 2026-08-06
and parts of it have since been done; trust this section over that one.

### Must be done, or the submission fails

- [ ] **No mailbox exists for the domain.** `dig +short MX spoondrop.app`
      returns nothing, so mail to `support@`, `privacy@` and `legal@` bounces.
      Three documents now name those addresses: the terms promise `legal@`
      answers **within 48 hours**, the privacy policy names `privacy@` for
      data requests, and the App Store support URL names `support@`. A rights
      complaint nobody receives is the exact thing the new terms section was
      written to prevent.
      → ImprovMX (free): two MX records and one TXT at Netlify, forwarding to
        Gmail. Cloudflare Email Routing also works but means moving the DNS.

- [ ] **Run `supabase/content_reports.sql`** in the SQL editor. Until it runs,
      the report button says so and offers the email address instead.

- [ ] **SMTP (Resend) is not configured.** Nobody can register and nobody can
      reset a password — which also means the App Review demo account has to
      exist and be confirmed before submitting, because the reviewer cannot
      create one.

- [ ] **Demo account for App Review**, confirmed, with its credentials in the
      review notes (`store/appstore-metadata.md` holds the draft).

- [x] ~~Screenshots.~~ Five are generated at 1206 x 2622 in
      store/screenshots/iphone-6.3, converted to sRGB because an embedded
      Display P3 profile made App Store Connect refuse the upload. iPad is no
      longer required. Still to upload, and worth retaking without the iOS
      picture-in-picture tab that sits at the right edge of all of them.

- [x] ~~Decide on iPad.~~ Done 2026-10-24: `supportsTablet` is false and
      build 8 carries it, so the iPad screenshot slot is gone along with the
      layout risk. iPad comes back in a later version with a layout of its own.

### Should be done, and is cheap

- [ ] **Data export is promised but not built.** `app/privacy.tsx` lists
      "Export your data" as a right. Apple does not require the feature and
      answering a request by hand is lawful, but the promise is already in
      writing. `expo-file-system` and `expo-sharing` are installed, so an
      `export_account()` RPC plus a button in Settings ships over OTA.

- [x] **The privacy policy is missing three third parties — closed, checked
      2026-12-10.** It was true when written. Section 4 now names RevenueCat,
      Stripe and Bright Data alongside Supabase, Google and Groq/OpenAI, and
      section 5 describes the error log down to the account id stored beside
      the stack trace.
      → This entry outlived the gap it described, and was quoted twice in
        December as though it were still open — including into a submission
        checklist. A closed finding left unticked costs more than an untracked
        one, because it is trusted.
      → What was genuinely wrong, and is now fixed: the RevenueCat line said
        it receives "your account id", which is only true once you have one.
        The SDK is configured the moment a price has to be rendered, so a
        guest who never signs up still gets an anonymous `$RCAnonymousID`
        sent to a processor. The line now says so.

- [ ] **A takedown clause for rights holders in the terms.** Section 5 now
      describes reporting; what it does not describe is what happens to a
      creator who keeps infringing, beyond losing the account.

### The switch to Lion Lane LLC — done 2026-12-05

The app moved to Team ID `886W9YK4YX` on 2026-12-05. It took one afternoon,
because there were no users and no subscribers: nothing to migrate, nothing to
break. The same move with two hundred subscribers would have been a different
afternoon.

Checked against Apple's own criteria on 2026-10-24, so the plan is settled:
1.0 ships from the personal account and moves afterwards. An app is
transferable only once **at least one version has been released** to the App
Store, and the bundle id is bound to the team that uploaded a build. Apps with
auto-renewable subscriptions ARE transferable — the claim to the contrary was
outdated — they just need an app-specific shared secret handed over.

Carried over: bundle id, ratings, reviews, in-app purchases, existing users
and their updates, analytics history. Kept by the sender: historical sales and
payment data, which matters for the books.

Before initiating:

- [x] **TestFlight switched off** — all five builds expired, testers and
      groups removed, Test Information cleared. Apple's dialog kept the
      criterion grey until the Test Information fields were empty, which is
      how we learned the grey marks really are checks and not notes.
- [x] Both accounts had the current paid and free agreements active. Lion
      Lane's only went Active once the W-9 was signed — an unsigned tax form
      leaves the Paid Apps Agreement in "Pending User Info", and a pending
      agreement blocks the transfer.
- [x] No product id collided; the LLC's account held no apps at all.
- [x] The app sat in no review state. The five retired `recipe_unlock_*`
      products did sit in "Developer Rejected", which is not one of the four
      statuses Apple lists as acceptable, and App Store Connect offers no way
      to delete a never-approved product. It did not block: that criterion is
      worded "should", not "can't".

Redone afterwards by the recipient:

- [x] **Sign in with Apple — does not apply. Verified 2026-12-05.** The
      identifier Apple issues is scoped to the team, so a transfer strands
      every existing Apple account. There are none; the app has no users at
      all. Had there been any: transfer identifiers must be generated with the
      old team's key before initiating and exchanged by the new team within 60
      days of acceptance, after which Apple's migration endpoint goes dark and
      the link between old and new account is gone for good.
- [ ] Push certificates, App Groups and keychain groups carry the old Team ID.
- [x] RevenueCat — all three credentials replaced on 2026-12-05. The in-app
      purchase key matters most: StoreKit 2 records no transaction without it,
      so a customer can pay and receive nothing. Key id `A43PU68JVV` →
      `9FW833SUVW`, issuer id `5a7bb058-…` → `9817588c-…`. Both had to change;
      an unchanged issuer id means the key was made in the wrong team. The
      .p8 downloads exactly once.
- [x] App Store Server Notifications — set by hand on 2026-12-05 after the
      **Apply in App Store Connect** button silently did nothing. See *Apple
      told RevenueCat nothing about refunds* above.
- [ ] EAS credentials, since the signing team changes.
- [ ] Promo codes cannot be generated after a transfer.
- [x] Governing law now names the State of New York, with an explicit
      carve-out for consumer rights the customer's own law gives them. German
      law was never chosen; it was left over from when the provider was a
      person in Berlin. **Still worth a lawyer's five minutes**: whether New
      York is the right choice, and whether these terms want a venue or
      arbitration clause at all — they have neither.
- [x] Address in `app/terms.tsx`, `app/privacy.tsx` and the website — done,
      and shipped over the air on 2026-12-03. The commit was not enough on its
      own: it landed after Build 8, so installed apps kept showing the Berlin
      address until the update went out.
- [x] `app/imprint.tsx` now matches the website: Lion Lane LLC provides the
      service, Tim Schäfer stays responsible for the content under §18 MStV.
      The old text said the responsible person was "at the address above",
      which stopped being true the moment the address above became a New York
      one.
- [x] Team ID in `website/.well-known/apple-app-site-association` — done
      2026-12-03, with **both** ids listed on purpose. An installed build
      keeps the signature it shipped with, so replacing the old id would have
      broken shared links for everyone already on Build 8.

### Still true from the older list

- [ ] **ALLOW_SANDBOX_PURCHASES — order matters, and the obvious order is
      wrong.** App Review tests in-app purchases in the sandbox, so the
      reviewer's purchases ARE sandbox purchases. With the flag off,
      verify-purchase answers them with `sandbox_purchase_refused` and the
      reviewer buys Premium and receives nothing — a certain rejection under
      guideline 2.1.
      → ON while the app is in review. OFF only after it is approved, before
        release. And ON again for every later update, because each one is
        reviewed in the sandbox too.
      → Not a toggle anyone will remember forever. Worth replacing with
        something that allows sandbox purchases only for named accounts, so
        there is nothing to switch.
      → **It only does half of what its name says, confirmed live 2026-12-10.**
        The flag sits in verify-purchase alone. revenuecat-webhook never looks
        at the environment and writes the entitlement regardless, so with the
        flag OFF a sandbox purchase still shows `sandbox_purchase_refused` in
        the app and still unlocks a minute later. Observed exactly that way.
      → Deliberately not fixed. Only a TestFlight or development build can
        make a sandbox purchase at all — an App Store build cannot opt into
        the sandbox — so the exposure is limited to people invited to test,
        who would mostly be comped anyway. Three lines in the webhook against
        a deploy on the path every real purchase unlocks through: the risk at
        the site is smaller than the risk of the repair.
      → What matters is that nobody later reads "the flag is off" as "sandbox
        purchases cannot grant access". They can. If external testers ever
        become people who should not have Premium, close it then.
- [ ] `STRIPE_SECRET_KEY` is unset; Karley's account has
      `payouts_enabled: false`.
- [x] **29 imported recipes have dead Instagram image URLs — gone, checked
      2026-12-14.** All 105 recipes have an image, every one of them in our
      own storage. Nothing points outside it and nothing is missing one:

          select split_part(split_part(image_url, '://', 2), '/', 1) as host,
                 count(*)
          from public.recipes where image_url is not null group by 1;
          -- one row: lcjnrpakgyxlagbdigmz.supabase.co, 105

          select count(*) from public.recipes
          where image_url is null or btrim(image_url) = .., -- 0

      They were re-imported or re-photographed at some point and nobody wrote
      it down, so the entry outlived the problem — the fourth finding this
      week that was already fixed. New imports cannot recreate it:
      app/creator/import.tsx copies the thumbnail in through
      uploadImageFromUrl() rather than linking to it.
- [ ] The creator application flow (apply → admin approves → role changes) has
      never been run end to end.

---

## ✅ Done (verified)

- [x] Core functionality (browse, save, plan, shop)
- [x] Swipe discovery with category filters
- [x] AI recipe import (photo, video, text)
- [x] Fridge Scan (Premium, 3 per rolling week, enforced server-side)
- [x] Creator pricing: per-recipe and profile memberships
- [x] Account deletion (GDPR/CCPA) — `delete_account()` RPC + web page
- [x] Privacy Policy and Terms pages (`docs/`)
- [x] Sign in with Apple — implemented in `app/login.tsx`
- [x] All SQL applied to production: payments, run_now, creator_pricing,
      harden_profiles, lock_recipe_content
- [x] Recipe content locked at the database — `ingredients`/`instructions` are
      not directly selectable; only `get_recipe_full` (paywalled) and
      `get_recipe_for_edit` (owner) return them
- [x] Privilege columns locked — `profiles.role` and `is_premium` are no longer
      client-writable

---

## 🔴 Blocking

### Security — must not ship as-is

- [x] **Purchase grants are self-serve — closed, verified 2026-12-09.**
      `grant_platform_entitlement`, `grant_recipe_purchase` and
      `grant_creator_entitlement` were SECURITY DEFINER, executable by any
      authenticated user, and verified no receipt. One RPC call with the anon
      key from the app bundle = free Premium, a free paid recipe, or a free
      membership.
      → Fixed by `supabase/revoke_self_grants.sql`. Whether that file had ever
        been run against production was unknown for weeks; it has now been
        checked directly rather than assumed:

            select has_function_privilege('authenticated',
              'public.grant_platform_entitlement(text,int)', 'execute');
            -- false

      → Entitlements are now written only by the service role, through
        `verify-purchase` and `revenuecat-webhook`.
      → Worth re-running that one-line check after any schema rebuild:
        `reset_and_rebuild.sql` recreates the functions with default grants,
        and the revoke is a separate file that is easy to forget.

- [ ] **AI keys ship inside the app.** `EXPO_PUBLIC_GEMINI_API_KEY` and
      `EXPO_PUBLIC_GROQ_API_KEY` are in the bundle (5 usages across
      `lib/openai.ts` and `lib/fridge.ts`). Anyone who unpacks the IPA/APK can
      spend them on anything. `supabase/functions/extract-video-recipe` and
      `instacart-list` already show the pattern: move the calls server-side.
      → Interim mitigation: set a hard budget cap in the Google Cloud console.

- [ ] **Creator onboarding is broken.** `app/influencer-login.tsx` promotes
      whoever signs in on that screen to `role = 'creator'`. That write now
      fails (harden_profiles closed it) and only logs a warning — so nobody
      becomes a creator any more. Decide: assign the role by hand in SQL, or
      build a real invite flow. It must not go back to self-promotion.

### Payments

- [ ] **RevenueCat still uses the test key** (`test_jEJSpmuLjQmQ…` in
      `lib/purchases.ts`). Replace with the real `appl_…` / `goog_…` keys.
- [ ] **Register every price point as a store product.** The app advertises
      $4.99/mo and $39.99/yr, and creators pick from fixed tiers. That is
      12 products in App Store Connect *and* Play Console *and* RevenueCat:
      - Premium monthly $4.99, yearly $39.99
      - Recipe unlock: $0.99 / $1.99 / $2.99 / $4.99 / $9.99
      - Creator membership: $2.99 / $4.99 / $6.99 / $9.99 / $14.99
      Product ids must match `RECIPE_PRICE_TIERS` / `CREATOR_SUB_TIERS` in
      `lib/pricing.ts` exactly, and the tier values must match the check
      constraints in `supabase/creator_pricing.sql`.
- [ ] Confirm the store price matches the in-app price. The app now says
      $4.99; a product still priced at $9.99 would charge the wrong amount.

### Build

- [ ] `npx expo prebuild --clean` — the iOS Share Extension target only exists
      after this. Sharing from Instagram has never been tested on a device.
- [ ] EAS production builds for both platforms.
- [ ] Bump `version` / `buildNumber` / `versionCode` in `app.json` (still 1.0.0 / 1 / 1).

### Store setup

- [ ] App Store Connect: create app, privacy questionnaire, privacy policy URL,
      age rating, export compliance.
- [ ] Play Console: create app, Data Safety form, privacy policy URL, content
      rating, signing key.
- [ ] Screenshots — iPhone 6.7"/6.5", iPad 12.9", Android phone.
- [ ] Feature graphic (1024 x 500, Android).
- [ ] App icon 1024x1024.
- [ ] Google OAuth configured for the production Supabase project.

---

## 🟢 Deliberately deferred (not blocking)

- [ ] **Instacart / Walmart hand-off** — shows "coming soon". The Instacart
      Developer Platform is invite-only and quotes 30–40 days from application
      to a production key. `supabase/functions/instacart-list` is built and
      deployed; set `INSTACART_API_KEY` and flip `FEATURES.partnerCheckout`.
      Apply early, the clock runs in parallel with everything else.
- [ ] **Premium is thin.** Only Fridge Scan and recipe import are gated. At
      $4.99/mo consider also gating family portions and multi-week planning.
- [ ] `FEATURES.payments` is declared but read nowhere — wire it up or delete
      it before someone relies on it.

---

## 🟡 Recommended (Before or Shortly After Launch)

### Security

- [ ] Add Sentry for error tracking
- [ ] Implement rate limiting on AI calls
- [ ] Add input sanitization for AI prompts
- [ ] Consider certificate pinning

### Analytics (Optional)

- [ ] Add analytics with user consent
- [ ] Track key events (sign up, recipe save, etc.)

### Performance

- [ ] Test on low-end devices
- [ ] Optimize image loading
- [ ] Add offline mode handling

### Testing

- [ ] Manual QA on iOS device
- [ ] Manual QA on Android device
- [ ] Test all auth flows
- [ ] Test guest mode restrictions
- [ ] Test AI import with various images

---

## 📝 App Store Metadata

### App Name
SpoonDrop

### Subtitle (iOS, 30 chars)
Family Meal Planning Made Easy

### Short Description (Android, 80 chars)
Discover recipes, plan meals, and shop smarter for your family.

### Full Description
```
SpoonDrop makes family meal planning effortless. Discover delicious recipes from top creators, plan your weekly meals, and generate smart shopping lists automatically.

FEATURES:
• Swipe to discover recipes tailored to your dietary preferences
• Import recipes from photos, videos, or text using AI
• Smart shopping lists grouped by store aisle
• Weekly meal planning with drag-and-drop
• Family portion calculator based on age and dietary needs
• Follow your favorite recipe creators
• Save favorites and build your recipe collection

Whether you're cooking for picky eaters, managing dietary restrictions, or just looking for dinner inspiration, SpoonDrop has you covered.

Download now and transform the way your family eats!
```

### Keywords (iOS, 100 chars)
recipes,meal planning,family meals,cooking,shopping list,dinner ideas,healthy eating,food

### Category
- Primary: Food & Drink
- Secondary: Health & Fitness

---

## 🚀 Release Commands

```bash
# 1. Update version in lib/version.ts
# 2. Update version in app.json
# 3. Build for production

# iOS
npx eas build --platform ios --profile production

# Android
npx eas build --platform android --profile production

# Submit to stores
npx eas submit --platform ios
npx eas submit --platform android
```

---

## 📅 Post-Launch

- [ ] Monitor crash reports
- [ ] Respond to user reviews
- [ ] Track key metrics
- [ ] Plan v1.1 features
