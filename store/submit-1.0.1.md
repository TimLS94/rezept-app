# Submitting 1.0.1

Version 1.0.0 has been live since 2026-11-15. 1.0.1 has existed only in
TestFlight since 2026-12-05 and has collected nine commits of work since the
build that carries it.

## Build 13, not build 12

Build 12 embeds commit `2512a34` — 5 December, before any of it. Nothing in
`app.json`, `package.json` or `eas.json` has changed since, so the native
layer is identical and build 12 plus the published updates would eventually
deliver the same app.

**Eventually** is the problem. `expo-updates` runs with the default timing:
the app launches on its embedded bundle and applies what it downloaded at the
*next* launch. So a reviewer's first launch, and every new downloader's first
launch, is the bundle frozen into the binary. For build 12 that bundle is now
days stale, and it predates the paywall copy that explains the free trial —
which is live on the product as of 2026-12-10 and which that bundle says
nothing about.

Six minutes of build time removes the whole question.

## Before submitting

- [ ] **`ALLOW_SANDBOX_PURCHASES` must be ON.** App Review tests purchases in
      the sandbox, so the reviewer's purchases ARE sandbox purchases. With it
      off, verify-purchase answers `sandbox_purchase_refused`, the reviewer
      buys Premium and receives nothing, and that is a certain rejection under
      guideline 2.1. 43 sandbox events in `purchase_events` say it is on;
      confirm rather than assume.

- [ ] **The privacy policy still names three parties it does not have.** It
      lists Supabase, Google and Groq/OpenAI, but not RevenueCat, not Stripe,
      and not the error log (`app_errors` stores a stack trace beside a user
      id). Apple compares the privacy label against the linked policy and a
      gap between them is its own rejection reason.

      RevenueCat is the sharp end: the SDK is configured as soon as a price
      has to be rendered, which happens for a guest who never signed up, so a
      device-level identity reaches a processor the policy does not mention.
      Fixable over the air — `app/privacy.tsx`, then `python3
      website/_generate.py`.

- [ ] **The EAS submit key belongs to the old team.** `eas submit` uses the
      App Store Connect API key stored on EAS servers in preference to
      anything in the environment: `[Expo] EAS Submit 4TgPx_YmVq`, key id
      `246BN3WZT6`, issued under `VUNC3SZN95`. It was worked around twice in
      December by putting `ascApiKeyPath` / `ascApiKeyId` /
      `ascApiKeyIssuerId` into eas.json and reverting afterwards. Replace it
      properly instead:

          eas credentials --platform ios
          → production → App Store Connect: Manage your API Key

- [ ] **Decide the introductory offer's reach.** It is on Premium Monthly
      only, available to new subscribers from 2026-12-10 to 2027-03-01. The
      yearly plan deliberately has none: three months free followed by a
      full year charged at once is the kind of transition that produces
      refund requests rather than subscribers.

## Commands

    npx eas-cli@latest build --platform ios --profile production
    npx eas-cli@latest submit --platform ios --latest

## What's New — paste into App Store Connect

    Cook from what you already have.

    The fridge scan now answers in three ways: recipes from creators,
    recipes from your own cookbook, and ideas built from your ingredients
    on the spot. Switch between them without scanning again.

    Also in this version:
    • Swiping in Discover shows you how it works, and a recipe you like
      visibly lands in your favourites.
    • Imported recipes keep their pictures. They used to point at the
      source, which eventually went away.
    • Premium is free for the first three months.

## Afterwards

Releasing 1.0.1 is also what moves the public App Store page from
"Tim Schaefer" to Lion Lane LLC, and what finally reunites the update
lineage: everyone is on runtime 1.0.0 today and nothing published since
2026-12-05 has reached them.
