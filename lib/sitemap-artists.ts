import { loadConcertRegionRows } from '@/lib/ticket-regions';
import type { SitemapEntry } from '@/lib/sitemap-xml';
import {
  canonicalArtistPath,
  getArtistIdentityDirectory,
  getPublishedTourProfileSlugs,
  isLiveTourDate,
  resolveArtistIdentity,
} from '@/lib/tour-profile';
import { getSeededTourProfile } from '@/lib/tour-profile-seeds';

/**
 * Every artist profile that may be indexed.
 *
 * There is no `/artist/<slug>` route: a profile lives at
 * `/tickets/<region>/artist/<slug>`, is region-scoped, and `getTourPageData`
 * returns `null` unless that region has concert rows for the artist. So the unit
 * here is a **(region, artist)** pair, and the pairs come from `koncerti` — the
 * same source the page resolves against.
 *
 * The page's own indexability rule decides membership, not just "has tickets":
 *
 *   shouldIndex = aiStatus === 'reviewed'
 *              || contentOrigin === 'seeded'
 *              || hasLiveTourDates(group)
 *
 * The ticket sitemap used to carry only the third case, so a published, reviewed
 * profile whose tour had finished was missing from every sitemap while the page
 * itself was happy to be indexed. This is that gap closed — and it still never
 * advertises a page that emits `noindex`.
 */
export async function loadArtistSitemapEntries(): Promise<SitemapEntry[]> {
  const rows = await loadConcertRegionRows();
  if (rows.length === 0) return [];

  const [directory, publishedSlugs] = await Promise.all([
    getArtistIdentityDirectory(),
    getPublishedTourProfileSlugs(),
  ]);

  const byUrl = new Map<string, { slug: string; live: boolean }>();

  for (const row of rows) {
    const region = row.region?.trim().toLowerCase();
    const artistName = row.artist_name?.trim();
    if (!region || !artistName) continue;

    const { canonicalSlug } = resolveArtistIdentity(artistName, directory);
    if (!canonicalSlug) continue;

    const url = canonicalArtistPath(region, canonicalSlug);
    const entry = byUrl.get(url) ?? { slug: canonicalSlug, live: false };
    if (isLiveTourDate(row.date)) entry.live = true;
    byUrl.set(url, entry);
  }

  return Array.from(byUrl.entries())
    .filter(([, entry]) => (
      entry.live
      || publishedSlugs.has(entry.slug)
      || Boolean(getSeededTourProfile(entry.slug))
    ))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([url, entry]) => ({
      url,
      priority: entry.live ? 0.7 : 0.6,
      // A finished tour still has a page, but it changes rarely.
      changeFrequency: entry.live ? 'daily' as const : 'monthly' as const,
    }));
}
