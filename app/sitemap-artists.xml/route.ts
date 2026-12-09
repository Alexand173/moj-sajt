import { loadArtistSitemapEntries } from '@/lib/sitemap-artists';
import { renderUrlset, xmlResponse } from '@/lib/sitemap-xml';

/**
 * `/sitemap-artists.xml` — artist profiles.
 *
 * One URL per artist: `/artist/<slug>`. The region-scoped form
 * (`/tickets/uk/artist/deftones`) is gone — it made one artist several pages and
 * dropped the page from search as soon as the tour left that region.
 *
 * The file lists the artists with dates on file, plus published and seeded profiles
 * whose tours have finished, and nothing that the page marks `noindex`.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const entries = await loadArtistSitemapEntries();

  return xmlResponse(renderUrlset(entries));
}
