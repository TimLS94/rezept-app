# Backup before the transfer to Lion Lane LLC

Apple removes the app from the sending account once a transfer completes:

> Because an app is removed from your account after an app transfer, you
> should back up all information about the app before you transfer it.

`appstore-listing.json` / `.md` and `screenshots/` were pulled from Apple's
public lookup endpoint on 2026-12-05. That covers the listing a shopper sees.

## What this does NOT cover — save these by hand

The public endpoint has no access to any of it. In App Store Connect, open each
page in the **personal team** and print it to PDF into this folder.

- [ ] **App privacy** — the data-collection answers. The recipient has to
      confirm them when accepting, and without them no new version can be
      submitted. Most important item on this list.
- [ ] **Keywords** — never public, and gone with the app.
- [ ] **Promotional text** and **subtitle**.
- [ ] **Pricing and availability** — price tier, the 175 countries.
- [ ] **In-App Purchases** — product IDs, reference names, prices,
      subscription group, per-language display names.
- [ ] **App Review Information** — demo account, contact, review notes.
- [ ] **Age rating questionnaire** answers.
- [ ] **TestFlight Test Information**, before it gets cleared for the transfer.

## Why the screenshots are here even though Apple keeps them

They survive the transfer. They are here because re-uploading them is the one
recovery that needs the original files, and the originals live on a laptop.
