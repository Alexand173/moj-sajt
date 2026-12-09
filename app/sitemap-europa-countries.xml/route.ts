import { europaCountryGenrePaths } from '@/lib/site-structure';
import { renderUrlset, xmlResponse, type SitemapEntry } from '@/lib/sitemap-xml';

/**
 * `/sitemap-europa-countries.xml` — the country layer beneath Europa.
 *
 * Only Europa has one: `/region/europa/<country>/<genre>` for Germany, France,
 * Italy, Poland, the Nordics, the Baltics and the Balkans. Asia's equivalent depth
 * is `/region/asia/<genre>`, already listed by the regions sitemap.
 *
 * The list is built from `EUROPA_SUBREGIONS` rather than a second hard-coded array,
 * so a subregion added to the navigation cannot be forgotten here.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const entries: SitemapEntry[] = europaCountryGenrePaths().map((url) => ({
    url,
    priority: 0.65,
    changeFrequency: 'weekly',
  }));

  return xmlResponse(renderUrlset(entries));
}
