import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The two Spotify helpers used to live in two files, each with its own token
 * request. These tests pin the merged module's contract: one token for every
 * lookup, one request when several callers start at once, and a renewal once the
 * hour is up.
 *
 * The token is module state, so every test imports a fresh copy, and no test
 * touches the network.
 */

const TOKEN_BODY = { access_token: 'token-1', expires_in: 3600 };

const SEARCH_BODY = {
  artists: {
    items: [{ id: 'artist-1', name: 'Idles', images: [{ url: 'https://i.scdn.co/image/aaa' }] }],
  },
};

const TOP_TRACKS_BODY = { tracks: [{ preview_url: 'https://p.scdn.co/mp3/preview' }] };

type FetchHandler = (url: string, init?: RequestInit) => Response;

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function stubFetch(handler: FetchHandler): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((input: unknown, init?: RequestInit) => Promise.resolve(handler(String(input), init)));
  vi.stubGlobal('fetch', fetchMock);

  return fetchMock;
}

/** A cold module, so the token cache starts empty. */
async function loadModule(): Promise<typeof import('@/lib/spotify')> {
  vi.resetModules();
  return import('@/lib/spotify');
}

function isTokenCall(url: string): boolean {
  return url === 'https://accounts.spotify.com/api/token';
}

beforeEach(() => {
  process.env.SPOTIFY_CLIENT_ID = 'client-id';
  process.env.SPOTIFY_CLIENT_SECRET = 'client-secret';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete process.env.SPOTIFY_CLIENT_ID;
  delete process.env.SPOTIFY_CLIENT_SECRET;
});

describe('getSpotifyAccessToken', () => {
  it('requests one token and reuses it for later callers', async () => {
    const fetchMock = stubFetch(() => jsonResponse(TOKEN_BODY));
    const { getSpotifyAccessToken } = await loadModule();

    expect(await getSpotifyAccessToken()).toBe('token-1');
    expect(await getSpotifyAccessToken()).toBe('token-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shares a single request between callers that start together', async () => {
    const fetchMock = stubFetch(() => jsonResponse(TOKEN_BODY));
    const { getSpotifyAccessToken } = await loadModule();

    const tokens = await Promise.all([
      getSpotifyAccessToken(),
      getSpotifyAccessToken(),
      getSpotifyAccessToken(),
    ]);

    expect(tokens).toEqual(['token-1', 'token-1', 'token-1']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renews the token once it has expired', async () => {
    let issued = 0;
    const fetchMock = stubFetch(() => {
      issued += 1;
      return jsonResponse({ access_token: `token-${issued}`, expires_in: 61 });
    });

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T00:00:00Z'));

    const { getSpotifyAccessToken } = await loadModule();

    expect(await getSpotifyAccessToken()).toBe('token-1');

    // `expires_in: 61` leaves a one-second margin after the 60-second early renewal.
    vi.setSystemTime(new Date('2026-12-03T00:00:05Z'));

    expect(await getSpotifyAccessToken()).toBe('token-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports no token instead of calling Spotify when credentials are absent', async () => {
    delete process.env.SPOTIFY_CLIENT_ID;
    const fetchMock = stubFetch(() => jsonResponse(TOKEN_BODY));
    const { getSpotifyAccessToken } = await loadModule();

    expect(await getSpotifyAccessToken()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getArtistImage', () => {
  it('returns the first artist image, authorized with the cached token', async () => {
    const fetchMock = stubFetch((url) => (isTokenCall(url) ? jsonResponse(TOKEN_BODY) : jsonResponse(SEARCH_BODY)));
    const { getArtistImage } = await loadModule();

    expect(await getArtistImage('Idles')).toBe('https://i.scdn.co/image/aaa');

    const searchCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/search'));
    expect(String(searchCall?.[0])).toBe('https://api.spotify.com/v1/search?q=Idles&type=artist&limit=1');
    expect((searchCall?.[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer token-1' });
  });

  it('returns null when the search fails', async () => {
    stubFetch((url) => (isTokenCall(url) ? jsonResponse(TOKEN_BODY) : jsonResponse({}, false, 503)));
    const { getArtistImage } = await loadModule();

    expect(await getArtistImage('Idles')).toBeNull();
  });
});

describe('getArtistData', () => {
  it('returns the name, artwork and top-track preview', async () => {
    const fetchMock = stubFetch((url) => {
      if (isTokenCall(url)) return jsonResponse(TOKEN_BODY);
      if (url.includes('/search')) return jsonResponse(SEARCH_BODY);
      return jsonResponse(TOP_TRACKS_BODY);
    });

    const { getArtistData } = await loadModule();

    expect(await getArtistData('Idles')).toEqual({
      name: 'Idles',
      image: 'https://i.scdn.co/image/aaa',
      preview_url: 'https://p.scdn.co/mp3/preview',
    });

    // The preview is market-dependent, so the market the site publishes for is kept.
    const topTracksCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/top-tracks'));
    expect(String(topTracksCall?.[0])).toBe('https://api.spotify.com/v1/artists/artist-1/top-tracks?market=RS');
  });

  it('keeps the artwork when only the top-tracks call fails', async () => {
    stubFetch((url) => {
      if (isTokenCall(url)) return jsonResponse(TOKEN_BODY);
      if (url.includes('/search')) return jsonResponse(SEARCH_BODY);
      return jsonResponse({}, false, 429);
    });

    const { getArtistData } = await loadModule();

    expect(await getArtistData('Idles')).toEqual({
      name: 'Idles',
      image: 'https://i.scdn.co/image/aaa',
      preview_url: null,
    });
  });

  it('returns null when Spotify knows no such artist', async () => {
    stubFetch((url) => (isTokenCall(url) ? jsonResponse(TOKEN_BODY) : jsonResponse({ artists: { items: [] } })));
    const { getArtistData } = await loadModule();

    expect(await getArtistData('Nobody At All')).toBeNull();
  });
});
