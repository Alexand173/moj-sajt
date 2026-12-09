import { NextResponse } from 'next/server';

/**
 * The XML mechanics behind every sitemap route handler.
 *
 * Four handlers render the same two documents (`<urlset>` and `<sitemapindex>`),
 * and each of them used to be a place where the header, the escaping or the date
 * format could quietly drift. They all go through here instead.
 */

export const SITEMAP_BASE_URL = 'https://musictop.net';

/** Google refuses a sitemap above 50 000 URLs; stop short of the ceiling. */
export const MAX_URLS_PER_SITEMAP = 49_000;

export type SitemapChangeFrequency =
  | 'always'
  | 'hourly'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'never';

export type SitemapEntry = {
  /** A site path (`/region/us/rock`) or an absolute URL. */
  url: string;
  /**
   * Only set it when the page genuinely has a date. An invented `lastModified` is
   * worse than none: Google discounts unreliable `lastmod` for the whole file.
   */
  lastModified?: string | Date;
  changeFrequency: SitemapChangeFrequency;
  priority: number;
};

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/**
 * An article slug containing `&` would otherwise invalidate the whole document,
 * and one bad character costs the entire file, not just the URL.
 */
export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character] ?? character);
}

function absoluteUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `${SITEMAP_BASE_URL}${url}`;
}

function isoDate(value: string | Date | undefined): string | null {
  if (!value) return null;

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function formatPriority(priority: number): string {
  const clamped = Math.min(Math.max(priority, 0), 1);
  return clamped.toFixed(1);
}

export function renderUrlset(entries: SitemapEntry[]): string {
  const limited = entries.slice(0, MAX_URLS_PER_SITEMAP);

  if (entries.length > MAX_URLS_PER_SITEMAP) {
    console.warn(`Sitemap truncated from ${entries.length} to ${MAX_URLS_PER_SITEMAP} URLs; shard it further.`);
  }

  const urls = limited
    .map((entry) => {
      const lastModified = isoDate(entry.lastModified);

      return [
        '  <url>',
        `    <loc>${escapeXml(absoluteUrl(entry.url))}</loc>`,
        ...(lastModified ? [`    <lastmod>${lastModified}</lastmod>`] : []),
        `    <changefreq>${entry.changeFrequency}</changefreq>`,
        `    <priority>${formatPriority(entry.priority)}</priority>`,
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    '</urlset>',
    '',
  ].join('\n');
}

/**
 * The index carries no `<lastmod>`. Google treats it as optional for a
 * `<sitemapindex>`, and the only honest value would be the newest article in the
 * news child — which this route does not read, and should not pay for.
 */
export function renderSitemapIndex(locations: string[]): string {
  const sitemaps = locations
    .map((location) => [
      '  <sitemap>',
      `    <loc>${escapeXml(absoluteUrl(location))}</loc>`,
      '  </sitemap>',
    ].join('\n'))
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    sitemaps,
    '</sitemapindex>',
    '',
  ].join('\n');
}

/**
 * One response shape for every sitemap: the XML content type search engines
 * expect, and an edge cache so a crawl never waits on a cold read of the news
 * table while the copy refreshes in the background.
 */
export function xmlResponse(body: string): NextResponse {
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=1800, stale-while-revalidate=86400',
    },
  });
}
