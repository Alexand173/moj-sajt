import type { SitemapEntry } from '@/lib/sitemap-xml';
import {
  artistProfilePath,
  getArtistIdentityDirectory,
  getPublishedTourProfileSlugs,
  isLiveTourDate,
  loadArtistConcertRows,
  looksLikeEventListing,
  resolveArtistIdentity,
} from '@/lib/tour-profile';
import { getSeededTourProfile } from '@/lib/tour-profile-seeds';

/**
 * Every artist profile that may be indexed.
 *
 * The unit used to be a **(region, artist)** pair, because that was the shape of the
 * route: `/tickets/<region>/artist/<slug>`. Now a profile is `/artist/<slug>`, so the
 * unit is the artist — one URL no matter how many regions they are touring.
 *
 * Membership follows the page's own indexability rule, not just "has tickets":
 *
 *   shouldIndex = aiStatus === 'reviewed'   (published profiles are reviewed)
 *              || contentOrigin === 'seeded'
 *              || hasLiveDates
 *
 * Published profiles are listed even with no dates at all, which is the gap this
 * route exists to close — before, a finished tour silently removed the page from
 * every sitemap while the page itself kept answering 200.
 */
export async function loadArtistSitemapEntries(): Promise<SitemapEntry[]> {
  const [rows, directory, publishedSlugs] = await Promise.all([
    loadArtistConcertRows(),
    getArtistIdentityDirectory(),
    getPublishedTourProfileSlugs(),
  ]);

  /** slug → whether any date is still ahead. */
  const bySlug = new Map<string, boolean>();

  for (const row of rows) {
    const artistName = row.artist_name?.trim();
    if (!artistName) continue;
    // Ticket pages name events, not only acts: "Kings of Leon - Live at the Domain"
    // and "Gregory Porter Ticket + Hotel Packages" are listings, and a profile URL
    // for one is a thin page nobody searched for.
    if (looksLikeEventListing(artistName)) continue;

    const { canonicalSlug } = resolveArtistIdentity(artistName, directory);
    if (!canonicalSlug) continue;

    const live = isLiveTourDate(row.date);
    bySlug.set(canonicalSlug, Boolean(bySlug.get(canonicalSlug)) || live);
  }

  // A published profile is a page whether or not it has a tour to show.
  for (const slug of publishedSlugs) {
    if (!bySlug.has(slug)) bySlug.set(slug, false);
  }

  return Array.from(bySlug.entries())
    /**
     * The page's own rule, applied here as well: a fallback profile around a tour
     * that has already played sets `robots: noindex`, and advertising a `noindex`
     * URL costs crawl budget for nothing. Every artist with a date on file has a
     * page — only the ones that may be indexed belong in the file.
     */
    .filter(([slug, live]) => live || publishedSlugs.has(slug) || Boolean(getSeededTourProfile(slug)))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([slug, live]) => ({
      url: artistProfilePath(slug),
      priority: live ? 0.7 : 0.6,
      // A finished tour still has a page, but it changes rarely.
      changeFrequency: live ? 'daily' as const : 'monthly' as const,
    }));
}
