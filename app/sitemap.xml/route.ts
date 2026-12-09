import { renderSitemapIndex, xmlResponse } from '@/lib/sitemap-xml';

/**
 * `/sitemap.xml` — the sitemap index.
 *
 * This replaced `app/sitemap.ts`, Next's native metadata sitemap, when the URL set
 * outgrew a single file: the native one already warned at ~6.6k URLs that it was
 * heading for Google's 50 000 limit, and it mixed articles with hubs.
 *
 * Five children: the article, region and Europa lists, artist profiles (which
 * include published and seeded profiles whose tours have finished), and the ticket
 * hubs plus festival pages that the native sitemap used to carry — they would
 * otherwise disappear from search when it was deleted.
 *
 * `robots.ts` still advertises `/sitemap.xml`, so no other file changes.
 */
export const revalidate = 1800;

const CHILD_SITEMAPS = [
  '/sitemap-news.xml',
  '/sitemap-regions.xml',
  '/sitemap-europa-countries.xml',
  '/sitemap-artists.xml',
  '/sitemap-tickets.xml',
];

export async function GET(): Promise<Response> {
  return xmlResponse(renderSitemapIndex(CHILD_SITEMAPS));
}
