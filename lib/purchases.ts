import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { supabase } from './supabase';

// Expo Go has no native RevenueCat module — the SDK falls back to a "browser
// mode" whose network calls fail. Skip RevenueCat entirely there; it only runs
// in a real dev/store build. (Entitlement checks still work via Supabase.)
const isExpoGo = Constants.executionEnvironment === 'storeClient';

// ── RevenueCat integration ──────────────────────────────────────────────────
// PLACEHOLDERS — fill these from the RevenueCat dashboard, then create an EAS
// dev build. Until real keys are set (and the native module is present), every
// function here is an inert no-op so the app keeps running in Expo Go.
//
//   RC_IOS_KEY / RC_ANDROID_KEY : Project → API keys (public app-specific keys)
//   ENTITLEMENT_ID              : the entitlement you map the sub to (e.g. "premium")
// Replace with the real appl_… / goog_… keys from the RevenueCat dashboard once
// the App Store / Play Store apps are configured there. Until then these stay
// inert — see apiKeyIsProduction below for why a test key must never reach
// Purchases.configure() in a release build.
// These are the PUBLIC SDK keys (appl_… / goog_…). EXPO_PUBLIC_ is right for
// them: they identify the app to RevenueCat and are meant to ship in it. They
// are NOT the secret REST key — that one lives only in Supabase secrets as
// REVENUECAT_SECRET_KEY and must never appear here.
//
// Read from the environment so switching test → production is a config change
// rather than a code change; the literal stays as the fallback so a checkout
// without a .env still runs (inert, see apiKeyIsProduction).
const RC_FALLBACK_KEY = 'test_jEJSpmuLjQmQaisPFkcFZsROsrK';
const RC_IOS_KEY =
  process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ||
  process.env.EXPO_PUBLIC_REVENUECAT_KEY ||
  RC_FALLBACK_KEY;
const RC_ANDROID_KEY =
  process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY ||
  process.env.EXPO_PUBLIC_REVENUECAT_KEY ||
  RC_FALLBACK_KEY;
// Must match the RevenueCat entitlement identifier exactly (incl. spaces/case).
export const ENTITLEMENT_ID = 'Cook_App Pro';

let Purchases: any = null;
let configured = false;

// Lazy require: in Expo Go the native module doesn't exist, so importing it
// statically would crash. We only touch it once a dev build includes it.
function loadSDK(): any {
  if (isExpoGo) return null; // never load the SDK in Expo Go
  if (Purchases) return Purchases;
  try {
    Purchases = require('react-native-purchases').default;
  } catch {
    Purchases = null;
  }
  return Purchases;
}

function apiKey(): string {
  return Platform.OS === 'ios' ? RC_IOS_KEY : RC_ANDROID_KEY;
}

// A real, production RevenueCat key. Anything else means "don't configure".
//
// This guard is not cosmetic: RevenueCat's SDK detects its own test key in a
// release build and DELIBERATELY TERMINATES THE APP ("Wrong API Key … the app
// will close now to protect the security of test purchases"). SpoonDrop crashed
// on every launch in TestFlight for exactly that reason. Checking only for
// "PLACEHOLDER" wasn't enough — the test key contains no such marker.
//
// Skipping configure() costs nothing today: no IAP products are registered, so
// every purchase path already reports 'unavailable' and the UI says so plainly.
function apiKeyIsProduction(key: string): boolean {
  return /^(appl|goog)_/.test(key);
}

// True once real keys are set AND the native SDK is available (dev build).
export function purchasesAvailable(): boolean {
  if (isExpoGo) return false;
  return !!loadSDK() && apiKeyIsProduction(apiKey());
}

export type UnavailableReason =
  | 'expo-go' | 'no-module' | 'test-key' | 'not-configured' | 'no-offering';

/**
 * Why buying is off, when it is off.
 *
 * Three different faults produced one sentence — "Expo Go has no in-app
 * purchase module" — including in a TestFlight build, where Expo Go is not
 * involved and the sentence is simply untrue. Being told the wrong cause is
 * worse than being told nothing: it sends you to check the one thing that was
 * never the problem.
 */
/**
 * The raw state behind purchaseUnavailableReason(), for the error log.
 *
 * The reason alone has stopped being enough: two of them have been alternating
 * across restarts, which no single explanation covers. These are the values
 * the decision is actually made from, so the log answers the question instead
 * of narrowing it.
 *
 * The key is reported by prefix only. The whole point of the check is which
 * kind of key it is, and the key itself does not belong in a table.
 */
/**
 * What the store served, and what it said if it refused.
 *
 * The count alone turned out not to be enough: getOfferings() does not return
 * an empty list when products cannot be fetched, it throws — and RevenueCat's
 * message names the reason precisely, which is worth more than the fact that
 * something went wrong.
 */
export async function offeringsProbe(): Promise<{
  count: number;
  error?: string;
  code?: string | number;
}> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return { count: -1, error: 'not configured' };
  try {
    const offerings = await P.getOfferings();
    const count = Object.values(offerings?.all ?? {})
      .reduce((n: number, o: any) => n + (o?.availablePackages?.length ?? 0), 0);
    return { count, code: offerings?.current ? 'has-current' : 'no-current' };
  } catch (e: any) {
    return {
      count: -2,
      error: String(e?.message ?? e).slice(0, 400),
      code: e?.code ?? e?.userInfo?.readableErrorCode,
    };
  }
}

export function purchaseDiagnostics(): Record<string, unknown> {
  const k = apiKey();
  return {
    expoGo: isExpoGo,
    executionEnvironment: Constants.executionEnvironment,
    sdkLoaded: !!loadSDK(),
    keyPrefix: k.slice(0, 5),
    keyIsProduction: apiKeyIsProduction(k),
    configured,
    platform: Platform.OS,
  };
}

export function purchaseUnavailableReason(): UnavailableReason {
  if (isExpoGo) return 'expo-go';
  if (!loadSDK()) return 'no-module';
  if (!apiKeyIsProduction(apiKey())) return 'test-key';
  // configure() runs at sign-in. Not having run is a different fault from
  // not being able to run, and it was reported as neither.
  if (!configured) return 'not-configured';
  // Everything on this side is in order, so the gap is on the store's: the
  // products exist but no offering serves them, which is the one failure the
  // app cannot see from here and the dashboard shows at a glance.
  return 'no-offering';
}

/**
 * Configure the SDK if it is not configured yet, and say whether it is now.
 *
 * initPurchases() runs once, at sign-in, and gives up silently if anything is
 * not ready. On a fresh install that is the first launch, before the
 * over-the-air bundle has arrived — so the key in memory is the inert
 * fallback, configure is skipped, and nothing ever tries again. The update
 * lands with the real key, and the session it landed in still cannot sell
 * anything.
 *
 * Every path that needs the SDK now asks for it instead of assuming an
 * earlier call succeeded.
 */
async function ensureConfigured(): Promise<boolean> {
  if (configured) return true;
  const P = loadSDK();
  if (!P || !purchasesAvailable()) return false;
  try {
    const { data } = await supabase.auth.getUser();
    P.configure({ apiKey: apiKey(), appUserID: data?.user?.id });
    configured = true;
    return true;
  } catch {
    return false;
  }
}

export async function initPurchases(userId?: string): Promise<void> {
  const P = loadSDK();
  if (!P || !purchasesAvailable()) return;
  try {
    if (!configured) {
      P.configure({ apiKey: apiKey(), appUserID: userId });
      configured = true;
    } else if (userId) {
      await P.logIn(userId);
    }
  } catch {
    // never let purchase setup break app startup
  }
}

export async function logInPurchases(userId: string): Promise<void> {
  const P = loadSDK();
  if (!P || !configured) return;
  await P.logIn(userId).catch(() => {});
}

export async function logOutPurchases(): Promise<void> {
  const P = loadSDK();
  if (!P || !configured) return;
  await P.logOut().catch(() => {});
}

export type PremiumPlan = 'monthly' | 'annual';

/**
 * Both plans from the current offering, by RevenueCat's standard identifiers.
 *
 * The paywall used to take availablePackages[0] and offer whatever that
 * happened to be — which meant one plan existed as far as the user was
 * concerned, and which one depended on the order the dashboard returned them
 * in. A subscription screen that does not let someone choose monthly or
 * yearly is not a subscription screen.
 *
 * Falls back to matching on the package type, because an offering configured
 * by hand does not always use the $rc_ identifiers.
 */
export async function getPremiumPackages(): Promise<Partial<Record<PremiumPlan, any>>> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return {};
  try {
    const offerings = await P.getOfferings();
    const packages: any[] = offerings?.current?.availablePackages ?? [];

    const find = (rcId: string, type: string) =>
      packages.find(p => p?.identifier === rcId) ??
      packages.find(p => p?.packageType === type);

    return {
      monthly: find('$rc_monthly', 'MONTHLY'),
      annual: find('$rc_annual', 'ANNUAL'),
    };
  } catch {
    return {};
  }
}

/** Kept for callers that only need something to price. */
export async function getPremiumPackage(): Promise<any | null> {
  const { annual, monthly } = await getPremiumPackages();
  return annual ?? monthly ?? null;
}

// Human-readable price string for the paywall (e.g. "$9.99"), or null.
export async function getPremiumPriceString(): Promise<string | null> {
  const pkg = await getPremiumPackage();
  return pkg?.product?.priceString ?? null;
}

/**
 * An introductory offer, as the store describes it and for this account only.
 *
 * Two separate facts, and conflating them is how an app promises a free trial
 * it cannot deliver. `product.introPrice` says the OFFER exists — it is a
 * property of the product and identical for everyone. Whether THIS Apple
 * Account may still redeem it is a different question, because an offer can
 * be used once per subscription group and an existing or lapsed subscriber has
 * often used it already.
 *
 * So eligibility is asked for separately, and anything other than a clear yes
 * is treated as no. Failing closed costs an eligible newcomer a badge; failing
 * open shows "3 months free" to someone the store will charge immediately.
 */
export type IntroOffer = {
  /** The store confirmed this account can redeem it. Never assumed. */
  eligible: boolean;
  /** A free trial rather than a discounted first period. */
  free: boolean;
  /** "3 months", built from the store's own period rather than typed here. */
  duration: string;
  /** What the introductory period itself costs, as the store writes it. */
  priceString: string;
};

/** "3 months" / "1 week", from periodUnit + periodNumberOfUnits × cycles. */
function introDuration(intro: any): string {
  const units = Number(intro?.periodNumberOfUnits ?? 0);
  const cycles = Math.max(1, Number(intro?.cycles ?? 1));
  const total = units * cycles;
  const unit = String(intro?.periodUnit ?? '').toLowerCase();
  if (!total || !unit) return '';
  return `${total} ${total === 1 ? unit : `${unit}s`}`;
}

export async function getPremiumIntroOffers(): Promise<Partial<Record<PremiumPlan, IntroOffer>>> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return {};
  try {
    const { monthly, annual } = await getPremiumPackages();
    const byPlan: Array<[PremiumPlan, any]> = [['monthly', monthly], ['annual', annual]];

    const ids = byPlan
      .filter(([, pkg]) => pkg?.product?.introPrice && pkg?.product?.identifier)
      .map(([, pkg]) => String(pkg.product.identifier));
    if (ids.length === 0) return {};

    // Rejects if configure() has not run or the store cannot answer. Either
    // way we end up in the catch and advertise nothing.
    const eligibility: any = await P.checkTrialOrIntroductoryPriceEligibility(ids);

    const out: Partial<Record<PremiumPlan, IntroOffer>> = {};
    for (const [planKey, pkg] of byPlan) {
      const intro = pkg?.product?.introPrice;
      const id = pkg?.product?.identifier;
      if (!intro || !id) continue;
      const duration = introDuration(intro);
      if (!duration) continue;
      out[planKey] = {
        // 2 is INTRO_ELIGIBILITY_STATUS_ELIGIBLE. Compared as a number rather
        // than imported as an enum so a type-only import cannot drag the
        // native module into a build that does not have it.
        eligible: Number(eligibility?.[id]?.status) === 2,
        free: Number(intro?.price ?? -1) === 0,
        duration,
        priceString: String(intro?.priceString ?? ''),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** The store's own localized strings, so the paywall never has to guess. */
export async function getPremiumPriceStrings(): Promise<Partial<Record<PremiumPlan, string>>> {
  const { monthly, annual } = await getPremiumPackages();
  return {
    monthly: monthly?.product?.priceString,
    annual: annual?.product?.priceString,
  };
}

/**
 * What the store will actually charge for a product, as the store writes it.
 *
 * The app was printing its own number — usd(priceCents) out of the database —
 * next to a button that hands over to Apple. Those agree only while nobody
 * mistypes a price point in App Store Connect, and they already disagree for
 * everyone outside the United States: a reader in Germany was shown "$4.99"
 * and charged in euros.
 *
 * Asking the store removes both faults at once, and makes the tier list in
 * pricing.ts what it should have been all along — a way to pick a product,
 * not a claim about what it costs.
 *
 * Returns null when the store has nothing to say, and the caller keeps its
 * own figure rather than showing a blank where a price belongs.
 */
export async function storePriceString(productId: string): Promise<string | null> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return null;
  try {
    const offerings = await P.getOfferings();
    for (const o of Object.values(offerings?.all ?? {}) as any[]) {
      for (const pkg of o?.availablePackages ?? []) {
        if (pkg?.product?.identifier === productId) {
          return pkg.product.priceString ?? null;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export type PurchaseResult = 'success' | 'cancelled' | 'unavailable' | 'error';

export async function purchasePremium(plan: PremiumPlan = 'annual'): Promise<PurchaseResult> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return 'unavailable';
  try {
    const packages = await getPremiumPackages();
    // The chosen plan, or the other one if the offering only has one. Buying
    // silently the wrong term would be worse than saying it is unavailable.
    const pkg = packages[plan] ?? packages[plan === 'annual' ? 'monthly' : 'annual'];
    if (!pkg) return 'unavailable';
    const { customerInfo } = await P.purchasePackage(pkg);
    return customerInfo?.entitlements?.active?.[ENTITLEMENT_ID] ? 'success' : 'error';
  } catch (e: any) {
    if (e?.userCancelled) return 'cancelled';
    return 'error';
  }
}

/**
 * Open the Premium gate after a purchase.
 *
 * The price is no longer passed: the server reads it from RevenueCat, which is
 * the only party that actually knows what was charged. A client-supplied
 * amount was, at best, a guess it had no authority to make.
 */
export async function grantPlatformEntitlement(
  _product?: string,
): Promise<{ ok: boolean; error?: string; detail?: string }> {
  // Ask for the dev path whenever a real receipt is impossible — Expo Go, or a
  // RevenueCat test key. That deliberately includes TestFlight: with a test key
  // the store cannot charge anything, so without this there is no way to switch
  // Premium on and every premium feature is untestable on a device.
  //
  // This drops one of the two guards. __DEV__ no longer stands between a
  // release build and a free unlock; ALLOW_DEV_UNLOCK on the server is the only
  // thing left, and it is off by default. That is a testing-phase trade, and
  // `supabase secrets unset ALLOW_DEV_UNLOCK` is on the pre-launch list for
  // exactly this reason. The moment a production appl_ key is configured,
  // purchasesAvailable() turns true and this stops asking on its own.
  return verifyPurchase({ kind: 'platform', dev: !purchasesAvailable() });
}


/**
 * Ask the server to confirm a purchase and open the gate.
 *
 * The app never grants anything itself any more. It reports what it just
 * bought; verify-purchase checks that claim against RevenueCat's record of the
 * account before writing. A client that lies gets a 402.
 */
async function verifyPurchase(
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; detail?: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('verify-purchase', { body: payload });
    if (error) {
      // A 4xx or 5xx arrives here as a FunctionsHttpError whose message is
      // the status, not the reason. The reason is in the body, which has to
      // be read off the response — and the body now carries a `detail`
      // naming which refusal it was.
      const body = await error?.context?.json?.().catch(() => null);
      return { ok: false, error: body?.error ?? error.message, detail: body?.detail };
    }
    return { ok: !!data?.ok, error: data?.error, detail: data?.detail };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'verify-unreachable' };
  }
}

// ── Phase 2: creator-set prices ────────────────────────────────────────────
// Both flows are "charge through the store, then record it server-side", the
// same shape as grantPlatformEntitlement. The store is the source of truth for
// payment; the RPC is what actually opens the content gate.
//
// `productId` must be a registered IAP product — see lib/pricing.ts. Until the
// products exist in RevenueCat these return 'unavailable' rather than pretending
// to have charged anyone.

async function purchaseByProductId(productId: string): Promise<PurchaseResult> {
  const P = loadSDK();
  if (!P || !(await ensureConfigured())) return 'unavailable';
  try {
    const offerings = await P.getOfferings();
    const packages: any[] = Object.values(offerings?.all ?? {})
      .flatMap((o: any) => o?.availablePackages ?? []);
    const pkg = packages.find(p => p?.product?.identifier === productId);
    if (!pkg) return 'unavailable';
    await P.purchasePackage(pkg);
    return 'success';
  } catch (e: any) {
    if (e?.userCancelled) return 'cancelled';
    return 'error';
  }
}

// Buy a single recipe outright (permanent unlock).
export async function purchaseRecipe(
  recipeId: string,
  priceCents: number,
  productId: string,
): Promise<{ result: PurchaseResult; error?: string }> {
  const result = await purchaseByProductId(productId);
  if (result !== 'success') return { result };

  const v = await verifyPurchase({ kind: 'recipe', recipeId, productId });
  return v.ok ? { result: 'success' } : { result: 'error', error: v.error };
}

// Subscribe to one creator — unlocks everything they publish.
export async function purchaseCreatorSubscription(
  creatorId: string,
  priceCents: number,
  productId: string,
): Promise<{ result: PurchaseResult; error?: string }> {
  const result = await purchaseByProductId(productId);
  if (result !== 'success') return { result };

  const v = await verifyPurchase({ kind: 'creator', creatorId, productId });
  return v.ok ? { result: 'success' } : { result: 'error', error: v.error };
}

// Testing only. Clears the platform entitlement and the legacy is_premium flag
// so the paywall can be exercised again from a signed-in account.
//
// It does NOT cancel a real subscription — Apple and Google own that, and this
// app has no way to do it. If a live subscription exists, `syncEntitlements()`
// or the RevenueCat webhook will simply grant it back.
export async function revokePlatformEntitlement(): Promise<{ ok: boolean; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('revoke_platform_entitlement');
    if (error) return { ok: false, error: error.message };
    const d = data as any;
    return { ok: !!d?.ok, error: d?.error };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'exception' };
  }
}

export type SyncResult = { active: boolean; error?: string; details?: any };

// Reconcile RevenueCat → Supabase so the server-side content gate unlocks.
// Safe to call even if the edge function isn't deployed. Returns diagnostics.
export async function syncEntitlements(): Promise<SyncResult> {
  try {
    const { data, error } = await supabase.functions.invoke('sync-entitlements');
    if (error) return { active: false, error: error.message || 'invoke_failed' };
    const d = data as any;
    return { active: !!d?.active, error: d?.error, details: d };
  } catch (e: any) {
    return { active: false, error: e?.message || 'exception' };
  }
}

// Apple requires a visible "Restore Purchases" action.
export async function restorePurchases(): Promise<PurchaseResult> {
  const P = loadSDK();
  if (!P || !configured) return 'unavailable';
  try {
    const info = await P.restorePurchases();
    return info?.entitlements?.active?.[ENTITLEMENT_ID] ? 'success' : 'error';
  } catch {
    return 'error';
  }
}
