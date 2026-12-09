import { getPublicSupabaseClient } from '@/lib/supabase-public';
import { loadConcertRegionRows } from '@/lib/ticket-regions';
import { SITE_REGIONS } from '@/lib/site-structure';
import type { SitemapEntry } from '@/lib/sitemap-xml';
import {
  canonicalArtistPath,
  getArtistIdentityDirectory,
  isLiveTourDate,
  resolveArtistIdentity,
} from '@/lib/tour-profile';

/**
 * The ticketing and festival half of the sitemap.
 *
 * When `app/sitemap.ts` became a `<sitemapindex>`, its ticket hubs, live artist
 * profiles and festival pages had no child to live in — dropping them would have
 * removed real, ranking pages from search. This is that child.
 */

type TicketRouteBundle = {
  /** `/tickets/<region>` hubs for regions found in the concert feed. */
  hubs: SitemapEntry[];
  /** `/tickets/<region>/artist/<slug>` for artists with a date still on sale. */
  artists: SitemapEntry[];
};

/**
 * One pass over `koncerti` produces both the region hubs and the artist profiles.
 * Slugs go through the same identity directory the ticket pages use, so a sitemap
 * URL always matches the canonical page instead of a redirect. Artists whose whole
 * run has played stay out, because those pages are noindex.
 */
async function getTicketRoutes(): Promise<TicketRouteBundle> {
  const rows = await loadConcertRegionRows();
  if (rows.length === 0) return { hubs: [], artists: [] };

  const directory = await getArtistIdentityDirectory();
  const liveRegions = new Set<string>();
  const artists = new Map<string, { url: string; live: boolean }>();

  for (const row of rows) {
    const region = row.region?.trim().toLowerCase();
    const artistName = row.artist_name?.trim();
    if (!region || !artistName) continue;

    const { canonicalSlug } = resolveArtistIdentity(artistName, directory);
    if (!canonicalSlug) continue;

    const live = isLiveTourDate(row.date);
    if (live) liveRegions.add(region);

    const url = canonicalArtistPath(region, canonicalSlug);
    const entry = artists.get(url) ?? { url, live: false };
    if (live) entry.live = true;
    artists.set(url, entry);
  }

  return {
    hubs: Array.from(liveRegions)
      .sort((a, b) => a.localeCompare(b))
      .map((region) => ({
        url: `/tickets/${encodeURIComponent(region)}`,
        priority: 0.9,
        changeFrequency: 'daily' as const,
      })),
    artists: Array.from(artists.values())
      .filter((entry) => entry.live)
      .sort((a, b) => a.url.localeCompare(b.url))
      .map((entry) => ({
        url: entry.url,
        priority: 0.7,
        changeFrequency: 'daily' as const,
      })),
  };
}

type FestivalSitemapRow = {
  id: string | number;
  region: string | null;
  date_start: string | null;
};

/** PostgREST answers at most 1000 rows per response; festivals are far below it. */
const FESTIVAL_PAGE_SIZE = 1000;

/**
 * **Upcoming festivals only.** A festival page for a date that has passed is the
 * one thing a festivals sitemap must never advertise: the guide is a calendar of
 * what is still to come, and the regional pages already filter on `date_start`.
 *
 * The region comes from the row itself rather than a fixed list, because the
 * festival table stores whichever slug the importer used.
 */
async function getFestivalRoutes(): Promise<SitemapEntry[]> {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return [];

  const today = new Date().toISOString();

  try {
    const { data, error } = await supabase
      .from('festivals')
      .select('id, region, date_start')
      .gte('date_start', today)
      .order('date_start', { ascending: true })
      .range(0, FESTIVAL_PAGE_SIZE - 1);

    if (error) {
      console.warn('Could not load festival URLs for sitemap:', error.message);
      return [];
    }

    return ((data || []) as FestivalSitemapRow[])
      .filter((festival) => festival.id !== null && festival.region)
      .map((festival) => ({
        url: `/festivals/${encodeURIComponent(String(festival.region))}/${encodeURIComponent(String(festival.id))}`,
        priority: 0.7,
        changeFrequency: 'weekly' as const,
        // No `lastModified`: `date_start` is when the festival happens, not when the
        // page last changed, and the table carries no `updated_at`. An unreliable
        // `lastmod` is discounted for the whole file, so omitting it is the honest
        // choice until the refresh records a real modification time.
      }));
  } catch (error: unknown) {
    console.warn('Could not load festival URLs for sitemap:', error);
    return [];
  }
}

export async function loadTicketSitemapEntries(): Promise<SitemapEntry[]> {
  const [tickets, festivals] = await Promise.all([getTicketRoutes(), getFestivalRoutes()]);

  const ticketHubs: SitemapEntry[] = [
    { url: '/tickets', priority: 0.9, changeFrequency: 'daily' },
    ...SITE_REGIONS.map((region) => ({
      url: `/tickets/${region}`,
      priority: 0.9,
      changeFrequency: 'daily' as const,
    })),
  ];

  const festivalHubs: SitemapEntry[] = SITE_REGIONS.map((region) => ({
    url: `/festivals/${region}`,
    priority: 0.9,
    changeFrequency: 'daily',
  }));

  // A URL can arrive twice (a region in both the configured list and the feed), so
  // keep the first occurrence of each.
  return Array.from(
    new Map(
      [...ticketHubs, ...tickets.hubs, ...festivalHubs, ...tickets.artists, ...festivals]
        .map((entry) => [entry.url, entry]),
    ).values(),
  );
}
