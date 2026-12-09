import { loadArtistSitemapEntries } from '@/lib/sitemap-artists';
import { renderUrlset, xmlResponse } from '@/lib/sitemap-xml';

/**
 * `/sitemap-artists.xml` — artist profiles.
 *
 * The URLs are region-scoped (`/tickets/uk/artist/deftones`) because that is the
 * only route a profile has. They were previously a side effect of the ticket
 * sitemap, which listed just the artists with dates on sale; this file adds the
 * published and seeded profiles whose tours have finished, and nothing that the
 * page marks `noindex`.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const entries = await loadArtistSitemapEntries();

  return xmlResponse(renderUrlset(entries));
}
