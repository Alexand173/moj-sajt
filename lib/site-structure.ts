import { EUROPA_SUBREGIONS } from '@/lib/region-navigation';

/**
 * The region and genre map the site actually serves.
 *
 * It lived as a private const inside `app/sitemap.ts`; the sitemap is now split
 * across several route handlers, so the map moves here and every one of them reads
 * the same source. The slugs are the live ones — `rb-soul` and `dance-electronic`,
 * not the `rnb-soul` and `dance` a brief would assume — because a sitemap that
 * advertises a slug no page answers is worse than one that omits it.
 *
 * Dependency-free apart from the subregion list, so a route handler can import it
 * without pulling Supabase into the module graph.
 */

export type RegionSlug = 'us' | 'uk' | 'europa' | 'latino' | 'asia' | 'world' | 'jazz' | 'classical';

const WESTERN_GENRES = ['rock', 'pop', 'hip-hop', 'rb-soul', 'country', 'dance-electronic'] as const;

/** Europa charts metal instead of country, so its list is its own. */
const EUROPA_GENRES = ['rock', 'pop', 'hip-hop', 'rb-soul', 'metal', 'dance-electronic'] as const;

const ASIA_GENRES = ['j-pop', 'j-rock-metal', 'k-pop', 'c-pop', 'india', 'other'] as const;

export const REGION_GENRES: Record<RegionSlug, readonly string[]> = {
  us: WESTERN_GENRES,
  uk: WESTERN_GENRES,
  europa: EUROPA_GENRES,
  latino: WESTERN_GENRES,
  asia: ASIA_GENRES,
  world: WESTERN_GENRES,
  jazz: ['jazz'],
  classical: ['classical'],
};

export const SITE_REGIONS = Object.keys(REGION_GENRES) as RegionSlug[];

/** `/region/<region>` for every region, in a stable order. */
export function regionHubPaths(): string[] {
  return SITE_REGIONS.map((region) => `/region/${region}`);
}

/** `/region/<region>/<genre>` for every combination the site renders. */
export function regionGenrePaths(): string[] {
  return SITE_REGIONS.flatMap((region) => REGION_GENRES[region].map((genre) => `/region/${region}/${genre}`));
}

/**
 * `/region/europa/<subregion>/<genre>` — the country layer, which exists only
 * beneath Europa. Asia's depth is `/region/asia/<genre>`, already covered above.
 */
export function europaCountryGenrePaths(): string[] {
  return EUROPA_SUBREGIONS.flatMap(({ slug }) =>
    REGION_GENRES.europa.map((genre) => `/region/europa/${slug}/${genre}`),
  );
}
