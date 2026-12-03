/**
 * Spotify lookups: an artist's artwork and its most-played track.
 *
 * Server-only, and not a login. It uses the app's own client-credentials grant
 * (`SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`), which acts as the application
 * rather than as any one user — signing in *through* Spotify is a separate,
 * Supabase-side provider (see `app/api/auth/provider-status`).
 *
 * This module used to exist twice: `lib/spotify.ts` and `app/spotify.ts` each
 * carried their own token helper and neither shared anything. There is one token
 * endpoint and one grant here now, and the token is cached for its lifetime:
 * a client-credentials token is valid for an hour, so re-requesting one per
 * artist made a page that resolved twenty artists issue twenty token requests.
 */

const TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const API_BASE = 'https://api.spotify.com/v1';

/** Renew a minute early, so a token cannot expire between the check and the call. */
const EXPIRY_MARGIN_MS = 60_000;

/** Used when the token response omits `expires_in`, which it should not. */
const FALLBACK_TOKEN_LIFETIME_MS = 30 * 60_000;

type CachedToken = { value: string; expiresAt: number };

let cachedToken: CachedToken | null = null;
let pendingToken: Promise<string | null> | null = null;

type SpotifySearchResponse = {
  artists?: { items?: Array<{ id?: string; name?: string; images?: Array<{ url?: string }> }> };
};

type SpotifyTopTracksResponse = {
  tracks?: Array<{ preview_url?: string | null }>;
};

export type ArtistSpotifyData = {
  name: string;
  image: string | null;
  preview_url: string | null;
};

function basicAuthHeader(): string | null {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;

  if (!clientId || !clientSecret) return null;

  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

async function requestToken(): Promise<string | null> {
  const authorization = basicAuthHeader();
  if (!authorization) {
    console.warn('Spotify credentials are not configured; skipping the lookup.');
    return null;
  }

  try {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authorization}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      cache: 'no-store',
    });

    if (!response.ok) {
      console.error(`Spotify token request failed with ${response.status}.`);
      return null;
    }

    const payload = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof payload.access_token !== 'string' || !payload.access_token) return null;

    const lifetimeMs = typeof payload.expires_in === 'number' && payload.expires_in > 0
      ? payload.expires_in * 1000
      : FALLBACK_TOKEN_LIFETIME_MS;

    cachedToken = {
      value: payload.access_token,
      expiresAt: Date.now() + Math.max(lifetimeMs - EXPIRY_MARGIN_MS, 0),
    };

    return payload.access_token;
  } catch (error: unknown) {
    console.error('Spotify token request failed:', error);
    return null;
  }
}

/**
 * A valid app token, from the cache when it has not expired.
 *
 * Concurrent callers share one in-flight request: a cold cache reached by several
 * artists at once must not open several token requests.
 */
export async function getSpotifyAccessToken(): Promise<string | null> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  if (!pendingToken) {
    pendingToken = requestToken().finally(() => {
      pendingToken = null;
    });
  }

  return pendingToken;
}

/** The first artist's artwork for a name, or `null` when Spotify has none. */
export async function getArtistImage(name: string): Promise<string | null> {
  const token = await getSpotifyAccessToken();
  if (!token) return null;

  try {
    const response = await fetch(
      `${API_BASE}/search?q=${encodeURIComponent(name)}&type=artist&limit=1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    if (!response.ok) {
      console.error(`Spotify search for "${name}" failed with ${response.status}.`);
      return null;
    }

    const data = (await response.json()) as SpotifySearchResponse;
    return data.artists?.items?.[0]?.images?.[0]?.url ?? null;
  } catch (error: unknown) {
    console.error(`Spotify search for "${name}" failed:`, error);
    return null;
  }
}

/**
 * The artist's name, artwork and top-track preview.
 *
 * `market=RS` is kept from the original implementation: Spotify omits
 * `preview_url` for some markets, and this is the market the site publishes for.
 */
export async function getArtistData(artistName: string): Promise<ArtistSpotifyData | null> {
  const token = await getSpotifyAccessToken();
  if (!token) return null;

  try {
    const searchResponse = await fetch(
      `${API_BASE}/search?q=${encodeURIComponent(artistName)}&type=artist&limit=1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    if (!searchResponse.ok) {
      console.error(`Spotify search for "${artistName}" failed with ${searchResponse.status}.`);
      return null;
    }

    const searchData = (await searchResponse.json()) as SpotifySearchResponse;
    const artist = searchData.artists?.items?.[0];

    if (!artist?.id) return null;

    const tracksResponse = await fetch(
      `${API_BASE}/artists/${artist.id}/top-tracks?market=RS`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    if (!tracksResponse.ok) {
      // The artwork is still worth returning; only the preview is missing.
      console.error(`Spotify top tracks for "${artistName}" failed with ${tracksResponse.status}.`);
      return {
        name: artist.name ?? artistName,
        image: artist.images?.[0]?.url ?? null,
        preview_url: null,
      };
    }

    const tracksData = (await tracksResponse.json()) as SpotifyTopTracksResponse;

    return {
      name: artist.name ?? artistName,
      image: artist.images?.[0]?.url ?? null,
      preview_url: tracksData.tracks?.[0]?.preview_url ?? null,
    };
  } catch (error: unknown) {
    console.error(`Spotify lookup for "${artistName}" failed:`, error);
    return null;
  }
}
