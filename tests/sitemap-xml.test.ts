import { describe, expect, it } from 'vitest';
import {
  SITEMAP_BASE_URL,
  escapeXml,
  renderSitemapIndex,
  renderUrlset,
  xmlResponse,
  type SitemapEntry,
} from '@/lib/sitemap-xml';
import {
  REGION_GENRES,
  SITE_REGIONS,
  europaCountryGenrePaths,
  regionGenrePaths,
  regionHubPaths,
} from '@/lib/site-structure';

/**
 * The sitemaps are the only place where one bad character can invalidate thousands
 * of URLs, so the XML helpers and the route lists are pinned here. No network.
 */

const ENTRY: SitemapEntry = {
  url: '/region/us/rock',
  changeFrequency: 'weekly',
  priority: 0.8,
};

describe('escapeXml', () => {
  it('neutralises the five XML characters', () => {
    expect(escapeXml('a & b < c > d " e \' f')).toBe('a &amp; b &lt; c &gt; d &quot; e &apos; f');
  });

  it('leaves a normal URL untouched', () => {
    expect(escapeXml('/region/europa/germany/rock')).toBe('/region/europa/germany/rock');
  });
});

describe('renderUrlset', () => {
  it('wraps one entry in a well-formed urlset', () => {
    const xml = renderUrlset([ENTRY]);

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
    expect(xml).toContain(`<loc>${SITEMAP_BASE_URL}/region/us/rock</loc>`);
    expect(xml).toContain('<changefreq>weekly</changefreq>');
    expect(xml).toContain('<priority>0.8</priority>');
  });

  it('omits lastmod when the page has no real date', () => {
    expect(renderUrlset([ENTRY])).not.toContain('<lastmod>');
  });

  it('writes an ISO date when one is supplied, from a string or a Date', () => {
    const withString = renderUrlset([{ ...ENTRY, lastModified: '2026-12-01T10:00:00Z' }]);
    const withDate = renderUrlset([{ ...ENTRY, lastModified: new Date('2026-12-01T10:00:00Z') }]);

    expect(withString).toContain('<lastmod>2026-12-01T10:00:00.000Z</lastmod>');
    expect(withDate).toContain('<lastmod>2026-12-01T10:00:00.000Z</lastmod>');
  });

  it('drops an unparseable date rather than writing an invalid one', () => {
    expect(renderUrlset([{ ...ENTRY, lastModified: 'not-a-date' }])).not.toContain('<lastmod>');
  });

  it('escapes a slug that would otherwise break the document', () => {
    const xml = renderUrlset([{ ...ENTRY, url: '/news/us/1-rock-&-roll' }]);

    expect(xml).toContain('<loc>https://musictop.net/news/us/1-rock-&amp;-roll</loc>');
    expect(xml).not.toContain('1-rock-&-roll');
  });

  it('keeps priority to one decimal and inside 0..1', () => {
    expect(renderUrlset([{ ...ENTRY, priority: 0.123 }])).toContain('<priority>0.1</priority>');
    expect(renderUrlset([{ ...ENTRY, priority: 2 }])).toContain('<priority>1.0</priority>');
    expect(renderUrlset([{ ...ENTRY, priority: -3 }])).toContain('<priority>0.0</priority>');
  });

  it('passes an absolute URL through unchanged', () => {
    expect(renderUrlset([{ ...ENTRY, url: 'https://example.com/x' }]))
      .toContain('<loc>https://example.com/x</loc>');
  });
});

describe('renderSitemapIndex', () => {
  it('lists every child as an absolute URL', () => {
    const xml = renderSitemapIndex(['/sitemap-news.xml', '/sitemap-regions.xml']);

    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${SITEMAP_BASE_URL}/sitemap-news.xml</loc>`);
    expect(xml).toContain(`<loc>${SITEMAP_BASE_URL}/sitemap-regions.xml</loc>`);
    expect(xml.match(/<sitemap>/g)).toHaveLength(2);
  });
});

describe('xmlResponse', () => {
  it('answers with the XML content type', () => {
    const response = xmlResponse('<?xml version="1.0" encoding="UTF-8"?>');

    expect(response.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toContain('s-maxage=1800');
  });
});

describe('the route lists', () => {
  it('covers every region hub exactly once', () => {
    const hubs = regionHubPaths();

    expect(hubs).toHaveLength(SITE_REGIONS.length);
    expect(new Set(hubs).size).toBe(hubs.length);
  });

  it('lists every direct genre page, and only those 32', () => {
    const genres = regionGenrePaths();

    // us, uk, latino, world (6 each) + asia (6) + jazz + classical.
    expect(genres).toHaveLength(32);
    expect(new Set(genres).size).toBe(genres.length);
    expect(genres).toContain('/region/asia/j-rock-metal');
    expect(genres).toContain('/region/classical/classical');
  });

  it('never lists a Europa genre directly — Europa charts live under a country', () => {
    const genres = regionGenrePaths();

    expect(genres.some((path) => path.startsWith('/region/europa/'))).toBe(false);
    expect(genres).not.toContain('/region/europa/rock');
    expect(genres).not.toContain('/region/europa/metal');
    // The Europa hub itself is still a real page and stays listed.
    expect(regionHubPaths()).toContain('/region/europa');
  });

  it('uses the slugs the site actually serves', () => {
    const genres = regionGenrePaths();

    expect(genres).toContain('/region/us/rb-soul');
    expect(genres).toContain('/region/asia/j-pop');
    // The brief's approximations would 404 against the live pages.
    expect(genres).not.toContain('/region/us/rnb-soul');
    expect(genres).not.toContain('/region/us/dance');
  });

  it('gives Europa its 48 country/genre pages', () => {
    expect(europaCountryGenrePaths()).toHaveLength(48);
  });

  it('gives Europa a country layer and nothing else one', () => {
    const countries = europaCountryGenrePaths();

    expect(countries).toHaveLength(8 * REGION_GENRES.europa.length);
    expect(countries).toContain('/region/europa/germany/rock');
    expect(countries).toContain('/region/europa/balkan/metal');
    expect(countries.some((path) => path.startsWith('/region/asia/'))).toBe(false);
    expect(new Set(countries).size).toBe(countries.length);
  });

  it('builds every path from a known region and a known genre', () => {
    for (const path of regionGenrePaths()) {
      const [, , region, genre] = path.split('/');

      expect(SITE_REGIONS).toContain(region);
      expect(REGION_GENRES[region as keyof typeof REGION_GENRES]).toContain(genre);
    }
  });
});
