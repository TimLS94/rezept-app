import { supabase, getCurrentUser, updateByIdTolerant } from './supabase';

// The public-facing creator identity, edited in the Creator Studio and used as
// the `influencer_*` fields on every recipe the creator publishes.
export type CreatorProfile = {
  fullName: string;      // display name
  username: string;      // @handle (stored without the leading @)
  avatarUrl: string;
  bio: string;
  instagramUrl: string;
  tiktokUrl: string;
  website: string;
  // Pricing (Phase 2). Null = not offered. Values must be one of the tiers in
  // lib/pricing.ts — the DB rejects anything else via a check constraint.
  subscriptionEnabled: boolean;
  subscriptionPriceCents: number | null;
  defaultRecipePriceCents: number | null;
};

export const emptyCreatorProfile: CreatorProfile = {
  fullName: '',
  username: '',
  avatarUrl: '',
  bio: '',
  instagramUrl: '',
  tiktokUrl: '',
  website: '',
  subscriptionEnabled: false,
  subscriptionPriceCents: null,
  defaultRecipePriceCents: null,
};

// Strip a leading @ and lower-case it, so handles are stored consistently.
//
// Lower-casing is not cosmetic. The handle is a web address
// (spoondrop.app/@timcooks), addresses are matched case-insensitively, and the
// unique index that stops two creators taking the same one is on
// lower(username). Storing "TimCooks" next to "timcooks" would mean two
// profiles claiming one address.
export const normalizeHandle = (h: string) =>
  h.trim().replace(/^@+/, '').toLowerCase();

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 30;

/**
 * Why a handle is not acceptable, or null when it is.
 *
 * The character set is the one that survives being part of a URL without
 * being escaped into something nobody can read out loud. A handle is public
 * and permanent-ish, so it is worth being strict at the one moment somebody
 * types it.
 */
export function handleProblem(raw: string): string | null {
  const h = normalizeHandle(raw);
  if (!h) return 'Pick a handle. It is the address people reach your page at.';
  if (h.length < HANDLE_MIN) return `A handle needs at least ${HANDLE_MIN} characters.`;
  if (h.length > HANDLE_MAX) return `A handle can be at most ${HANDLE_MAX} characters.`;
  if (!/^[a-z0-9._-]+$/.test(h)) {
    return 'Use letters, numbers, dots, underscores and hyphens only.';
  }
  if (!/^[a-z0-9]/.test(h)) return 'Start the handle with a letter or a number.';
  return null;
}

/** The page this handle resolves to, for showing the creator their own link. */
export const creatorPageUrl = (handle: string) =>
  `https://spoondrop.app/@${normalizeHandle(handle)}`;

export async function getCreatorProfile(): Promise<CreatorProfile | null> {
  const user = await getCurrentUser();
  if (!user) return null;

  const { data } = await supabase
    .from('profiles')
    .select('full_name, username, avatar_url, bio, instagram_url, tiktok_url, website, subscription_enabled, subscription_price_cents, default_recipe_price_cents')
    .eq('id', user.id)
    .maybeSingle();

  return {
    fullName: data?.full_name ?? '',
    username: data?.username ?? '',
    avatarUrl: data?.avatar_url ?? '',
    bio: data?.bio ?? '',
    instagramUrl: data?.instagram_url ?? '',
    tiktokUrl: data?.tiktok_url ?? '',
    website: data?.website ?? '',
    subscriptionEnabled: data?.subscription_enabled ?? false,
    subscriptionPriceCents: data?.subscription_price_cents ?? null,
    defaultRecipePriceCents: data?.default_recipe_price_cents ?? null,
  };
}

// `degraded` = saved, but the pricing fields were dropped because
// creator_pricing.sql hasn't been run against this database yet.
type SaveResult = { ok: true; degraded?: boolean } | { error: string };

export async function updateCreatorProfile(p: CreatorProfile): Promise<SaveResult> {
  const user = await getCurrentUser();
  if (!user) return { error: 'not-authenticated' };

  const { error, degraded } = await updateByIdTolerant('profiles', user.id, {
      full_name: p.fullName.trim() || null,
      username: normalizeHandle(p.username) || null,
      avatar_url: p.avatarUrl || null,
      bio: p.bio.trim() || null,
      instagram_url: p.instagramUrl.trim() || null,
      tiktok_url: p.tiktokUrl.trim() || null,
      website: p.website.trim() || null,
      subscription_enabled: p.subscriptionEnabled,
      // A subscription with no price would be an unbuyable button.
      subscription_price_cents: p.subscriptionEnabled ? p.subscriptionPriceCents : null,
      default_recipe_price_cents: p.defaultRecipePriceCents,
    },
    ['default_recipe_price_cents'],
  );

  if (error) {
    // Postgres reports a taken handle as a unique-violation naming the index.
    // The raw message mentions "duplicate key value violates unique
    // constraint", which tells a creator nothing they can act on.
    if (/profiles_username_unique|duplicate key/i.test(error)) {
      return { error: `@${normalizeHandle(p.username)} is already taken. Pick another handle.` };
    }
    return { error };
  }
  return { ok: true, degraded };
}
