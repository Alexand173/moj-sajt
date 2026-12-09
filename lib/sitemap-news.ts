import { getPublicSupabaseClient } from '@/lib/supabase-public';
import { isMusicStory } from '@/lib/news-editorial';
import { isIndexedNewsArticle } from '@/lib/news-publication';
import { buildNewsArticlePath } from '@/lib/news-slug';
import type { SitemapEntry } from '@/lib/sitemap-xml';

/**
 * The article half of the sitemap.
 *
 * Moved out of `app/sitemap.ts` when that file became a `<sitemapindex>`; the
 * rules are unchanged, because they are the article page's own rules. A URL is
 * listed only when the page it points at will actually answer 200:
 *
 *   - the row is a validated rewrite (`isIndexedNewsArticle`),
 *   - it is music, not sport or business (`isMusicStory`), and
 *   - it has a source, since a sourceless article now 404s.
 *
 * A submitted URL the page itself refuses is worse than an absent one.
 */

type NewsSitemapRow = {
  id: string | number;
  region: string | null;
  created_at: string | null;
  /** The article page derives its canonical slug from this field alone. */
  title: string | null;
  /** Publication requires a source; without one the article page returns 404. */
  url: string | null;
  /** Read by the relevance rule alongside the headline. */
  excerpt: string | null;
  ai_content: string | null;
  ai_generated: boolean | null;
  ai_status: string | null;
};

/**
 * `url` is selected because publication depends on it: `isIndexedNewsArticle`
 * cannot tell an attributed article from an orphan without the column, and an
 * omitted column reads as "no source" for every row — which silently emptied the
 * article half of the sitemap once already.
 */
const NEWS_COLUMNS = 'id, region, created_at, title, excerpt, url, ai_content, ai_generated, ai_status';
/** PostgREST caps one response at 1000 rows by default, so a page is never larger. */
const NEWS_PAGE_SIZE = 1000;
/** Ceiling for the walk itself, in case the rewritten subset ever explodes. */
const NEWS_MAX_ROWS = 50_000;

/**
 * Walks every rewritten article without ever holding the article bodies.
 *
 * The two equality filters narrow the scan in Postgres (33k rows → the rewritten
 * subset), and `range()` windows keep each response to 1000 rows. Each page is
 * reduced to `{ url, lastModified }` inside the loop and then dropped, so the only
 * thing that accumulates is one small string per article — the 5–10 KB
 * `ai_content` body of a whole page is garbage as soon as the next page loads.
 *
 * The retainer is the result array, not the row buffer: ~6.6k articles cost on the
 * order of a megabyte, whereas retaining the rows themselves would cost ~50 MB.
 */
export async function loadNewsSitemapEntries(): Promise<SitemapEntry[]> {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return [];

  const entries = new Map<string, SitemapEntry>();
  let scanned = 0;

  for (let from = 0; from < NEWS_MAX_ROWS; from += NEWS_PAGE_SIZE) {
    let batch: NewsSitemapRow[];

    try {
      const { data, error } = await supabase
        .from('news')
        .select(NEWS_COLUMNS)
        .eq('ai_generated', true)
        .eq('ai_status', 'generated')
        .not('ai_content', 'is', null)
        // A page with no source is not published, so advertising its URL here
        // would submit a 404. Both spellings of "no source" are excluded, because
        // an empty string is not a link either.
        .not('url', 'is', null)
        .neq('url', '')
        // A stable, unique sort is what makes offset paging repeatable.
        .order('id', { ascending: true })
        .range(from, from + NEWS_PAGE_SIZE - 1);

      if (error) {
        console.warn('Could not load news URLs for sitemap:', error.message);
        break;
      }

      batch = (data || []) as NewsSitemapRow[];
    } catch (error: unknown) {
      console.warn('Could not load news URLs for sitemap:', error);
      break;
    }

    scanned += batch.length;

    for (const article of batch) {
      if (!article.region || !isIndexedNewsArticle(article)) continue;
      if (!isMusicStory({ title: article.title, excerpt: article.excerpt, url: article.url })) continue;

      const url = buildNewsArticlePath(article.region, article.id, article.title);
      if (entries.has(url)) continue;

      entries.set(url, {
        url,
        priority: 0.75,
        changeFrequency: 'daily',
        lastModified: article.created_at || undefined,
      });
    }

    // A short page means the rewritten subset is exhausted; a full one means there
    // is probably another page behind it.
    if (batch.length < NEWS_PAGE_SIZE) break;
  }

  if (scanned >= NEWS_MAX_ROWS) {
    console.warn(`Sitemap news scan hit the ${NEWS_MAX_ROWS}-row ceiling; older articles may be missing.`);
  }

  console.info(`Sitemap: ${scanned} rewritten news rows scanned, ${entries.size} indexable articles listed.`);

  // Newest first, so a future URL cap trims the oldest stories, never the freshest.
  return Array.from(entries.values())
    .sort((a, b) => String(b.lastModified || '').localeCompare(String(a.lastModified || '')));
}
