import { loadTicketSitemapEntries } from '@/lib/sitemap-tickets';
import { renderUrlset, xmlResponse } from '@/lib/sitemap-xml';

/**
 * `/sitemap-tickets.xml` — ticket hubs, live artist profiles and festival pages.
 *
 * Not in the brief, but not optional either: these URLs used to live in the native
 * sitemap, and deleting that file without this child would have de-indexed them.
 *
 * Only artists whose run has not finished appear — the ticket pages mark the rest
 * noindex — and only festivals still ahead of today, since the guide is a calendar
 * of what is to come.
 */
export const revalidate = 1800;

export async function GET(): Promise<Response> {
  const entries = await loadTicketSitemapEntries();

  return xmlResponse(renderUrlset(entries));
}
