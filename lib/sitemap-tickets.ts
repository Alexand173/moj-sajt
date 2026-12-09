import { getPublicSupabaseClient } from '@/lib/supabase-public';
import { loadConcertRegionRows } from '@/lib/ticket-regions';
import { SITE_REGIONS } from '@/lib/site-structure';
import type { SitemapEntry } from '@/lib/sitemap-xml';

/**
 * The ticketing and festival half of the sitemap.
 *
 * When `app/sitemap.ts` became a `<sitemapindex>`, its ticket hubs and festival
 * pages had no child to live in — dropping them would have removed real, ranking
 * pages from search. Artist profiles used to be listed here too; they now have
 * `sitemap-artists.xml`, because "every profile that may be indexed" is a larger
 * set than "every artist with a date on sale" and deserves its own file.
 */

type TicketRouteBundle = {
  /** `/tickets/<region>` hubs for regions found in the concert feed. */
  hubs: SitemapEntry[];
};

/** One pass over `koncerti` decides which region hubs are worth advertising. */
async function getTicketRoutes(): Promise<TicketRouteBundle> {
  const rows = await loadConcertRegionRows();
  if (rows.length === 0) return { hubs: [] };

  const liveRegions = new Set<string>();

  for (const row of rows) {
    const region = row.region?.trim().toLowerCase();
    if (!region) continue;
    liveRegions.add(region);
  }

  return {
    hubs: Array.from(liveRegions)
      .sort((a, b) => a.localeCompare(b))
      .map((region) => ({
        url: `/tickets/${encodeURIComponent(region)}`,
        priority: 0.9,
        changeFrequency: 'daily' as const,
      })),
  };
}

type FestivalSitemapRow = {
  id: string | number;
  region: string | null;
  date_start: string | null;
  /** Present only once `20261209160000_add_festivals_date_end_updated_at` has run. */
  updated_at?: string | null;
};

/** PostgREST answers at most 1000 rows per response; festivals are far below it. */
const FESTIVAL_PAGE_SIZE = 1000;

type FestivalRoutes = {
  entries: SitemapEntry[];
  /**
   * Newest `updated_at` per region. A festival hub (`/festivals/<region>`) has no
   * row of its own, but its content changes exactly when one of its festivals does,
   * so the newest child is the honest `<lastmod>` for the hub.
   */
  regionLastModified: Map<string, string>;
};

/**
 * **Upcoming festivals only.** A festival page for a date that has passed is the
 * one thing a festivals sitemap must never advertise: the guide is a calendar of
 * what is still to come, and the regional pages already filter on `date_start`.
 *
 * The region comes from the row itself rather than a fixed list, because the
 * festival table stores whichever slug the importer used.
 */
async function getFestivalRoutes(): Promise<FestivalRoutes> {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return { entries: [], regionLastModified: new Map() };

  const today = new Date().toISOString();

  const query = (columns: string) => supabase
    .from('festivals')
    .select(columns)
    .gte('date_start', today)
    .order('date_start', { ascending: true })
    .range(0, FESTIVAL_PAGE_SIZE - 1);

  let rows: FestivalSitemapRow[] = [];
  let hasUpdatedAt = true;
  const empty: FestivalRoutes = { entries: [], regionLastModified: new Map() };

  const { data, error } = await query('id, region, date_start, updated_at');

  if (error) {
    /**
     * Deploy-order guard. The migration that adds `updated_at` may not have run
     * yet, and PostgREST answers 42703 for an unknown column — which would empty
     * this whole file rather than one attribute. Fall back to the columns that have
     * always existed, and simply omit `<lastmod>` until the column is there.
     */
    if (error.code === '42703' || /updated_at/i.test(error.message)) {
      console.warn('Sitemap: festivals.updated_at is missing; run db:migrate to enable lastmod.');
      hasUpdatedAt = false;

      const retry = await query('id, region, date_start');
      if (retry.error) {
        console.warn('Could not load festival URLs for sitemap:', retry.error.message);
        return empty;
      }
      rows = (retry.data || []) as unknown as FestivalSitemapRow[];
    } else {
      console.warn('Could not load festival URLs for sitemap:', error.message);
      return empty;
    }
  } else {
    rows = (data || []) as unknown as FestivalSitemapRow[];
  }

  const regionLastModified = new Map<string, string>();
  const entries = rows
    .filter((festival) => festival.id !== null && festival.region)
    .map((festival) => {
      const region = String(festival.region);

      if (hasUpdatedAt && festival.updated_at) {
        const current = regionLastModified.get(region);
        if (!current || festival.updated_at > current) regionLastModified.set(region, festival.updated_at);
      }

      return {
        url: `/festivals/${encodeURIComponent(region)}/${encodeURIComponent(String(festival.id))}`,
        priority: 0.7,
        changeFrequency: 'weekly' as const,
        /**
         * A real modification time once the trigger exists. Never `date_start`: that
         * is when the festival happens, and an unreliable lastmod is discounted for
         * the whole file.
         */
        lastModified: hasUpdatedAt ? festival.updated_at || undefined : undefined,
      };
    });

  return { entries, regionLastModified };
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
    // The newest festival in the region is what changes that hub's content.
    lastModified: festivals.regionLastModified.get(region),
  }));

  // A URL can arrive twice (a region in both the configured list and the feed), so
  // keep the first occurrence of each.
  return Array.from(
    new Map(
      [...ticketHubs, ...tickets.hubs, ...festivalHubs, ...festivals.entries].map((entry) => [entry.url, entry]),
    ).values(),
  );
}
