const DEFAULT_SITE_ORIGIN = 'https://musictop.net';

function isLocalOrigin(origin: Location): boolean {
  return origin.hostname === 'localhost'
    || origin.hostname === '127.0.0.1'
    || origin.hostname === '[::1]';
}

/**
 * Whether a provider can actually complete a sign-in right now.
 *
 * Only asked for the `custom:` providers. Google and Facebook were verified
 * against Supabase and must keep their single-click path without an extra
 * round trip; Instagram and TikTok are configured outside this repository, so
 * the button's truthfulness has to be checked at click time.
 *
 * Fails open: a probe that cannot answer must never block a provider that works.
 */
export const isProviderAvailable = async (provider: string): Promise<boolean> => {
  if (typeof window === 'undefined') return false;

  try {
    const response = await fetch(
      `/api/auth/provider-status?provider=${encodeURIComponent(provider)}`,
      { cache: 'no-store' },
    );

    if (!response.ok) return true;

    const payload = (await response.json()) as { available?: unknown };
    return payload.available !== false;
  } catch {
    return true;
  }
};

export const PROVIDER_LABELS: Record<string, string> = {
  google: 'GOOGLE',
  facebook: 'FACEBOOK',
  'custom:instagram': 'INSTAGRAM',
  'custom:tiktok': 'TIKTOK',
};

export const getOAuthRedirect = () => {
  if (typeof window === 'undefined') {
    return `${DEFAULT_SITE_ORIGIN}/auth/callback`;
  }

  // Production is canonicalized from www.musictop.net to musictop.net by the
  // edge. Use the canonical callback so the redirect query is not discarded
  // before /auth/callback can exchange the authorization code.
  const origin = isLocalOrigin(window.location) ? window.location.origin : DEFAULT_SITE_ORIGIN;
  return `${origin}/auth/callback`;
};
