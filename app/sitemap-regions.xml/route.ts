import { regionGenrePaths, regionHubPaths } from '@/lib/site-structure';
import { renderUrlset, xmlResponse, type SitemapEntry } from '@/lib/sitemap-xml';

/**
 * `/sitemap-regions.xml` — every region hub and every region/genre chart page.
 *
 * `changefreq` is weekly because the pages behind these URLs are weekly charts:
 * the old single sitemap called them daily, which invited a crawl of pages that
 * only change once a week.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const hubs: SitemapEntry[] = regionHubPaths().map((url) => ({
    url,
    priority: 0.75,
    changeFrequency: 'weekly',
  }));

  const genres: SitemapEntry[] = regionGenrePaths().map((url) => ({
    url,
    priority: 0.8,
    changeFrequency: 'weekly',
  }));

  return xmlResponse(renderUrlset([...hubs, ...genres]));
}
