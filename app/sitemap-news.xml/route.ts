import { loadNewsSitemapEntries } from '@/lib/sitemap-news';
import { renderUrlset, xmlResponse } from '@/lib/sitemap-xml';

/**
 * `/sitemap-news.xml` — the published articles.
 *
 * The walk lives in `lib/sitemap-news.ts`; that module holds the publication rules
 * the article page itself enforces, so this route only renders. Every entry keeps
 * the article's real `created_at` as `<lastmod>` — a build timestamp would be
 * invented, and Google discounts unreliable `lastmod` for the whole file.
 *
 * Regenerated every 30 minutes, so a published article reaches the sitemap well
 * inside the same day.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const entries = await loadNewsSitemapEntries();

  return xmlResponse(renderUrlset(entries));
}
