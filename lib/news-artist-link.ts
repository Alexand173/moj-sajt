import { cache } from 'react';
import {
  buildArtistNameIndex,
  findArtistMentions,
  loadKnownArtistNames,
  type ArtistMention,
  type ArtistNameIndex,
} from '@/lib/news-artists';
import { getPublicSupabaseClient } from '@/lib/supabase-public';
import { TICKET_REGION_ORDER } from '@/lib/ticket-regions';
import {
  canonicalArtistPath,
  getArtistIdentityDirectory,
  getTourPageData,
  isLiveTourDate,
  normalizeArtistIdentity,
  resolveArtistIdentity,
} from '@/lib/tour-profile';

/**
 * The artist a news story is about, and the page that links it to a profile.
 *
 * News lost its connection to artists: an article carried no entity metadata, no
 * `about` in its schema, and nothing on the page pointed at a profile. The
 * vocabulary was already here — the same roster the relevance gate uses (chart and
 * tour names) can say who a headline is about — but it was never used for publishing.
 *
 * Three rules keep this honest:
 *
 *   1. The mention is only a candidate. The subject of the story is preferred over a
 *      name that merely appears: "Opened for Frank Sinatra" names a legacy artist and
 *      is somebody else's obituary, which is why `findArtistMentions` reports the
 *      preceding word.
 *   2. **The region comes from the tour data, not from the article.** An article
 *      filed under `europa` about a band playing the UK had no link at all under the
 *      old rule, which required the artist to have dates in the article's own region.
 *      A profile is region-scoped (`/tickets/<region>/artist/<slug>`), so the region
 *      is whichever one the artist is actually touring now — that page is the one a
 *      reader searching the artist's name wants.
 *   3. The profile still has to resolve — `getTourPageData` returns null without
 *      concert rows — so a link is never emitted to a URL that 404s, and a page that
 *      has live dates is indexable, so the link is never to a `noindex` page.
 */

export type NewsArtistLink = { name: string; href: string };

/** A name after one of these is a mention, not the subject of the story. */
const NOT_THE_SUBJECT = new Set([
  'for', 'with', 'featuring', 'feat', 'ft', 'by', 'from',
  'opened', 'opens', 'opening', 'support', 'supports', 'supporting',
  'vs', 'and', 'plus', 'after', 'joins', 'joined',
]);

/** Pure, so the preference order is testable without a database. */
export function pickSubjectMention(mentions: ArtistMention[]): ArtistMention | null {
  if (mentions.length === 0) return null;

  return mentions.find((mention) => !mention.previousWord || !NOT_THE_SUBJECT.has(mention.previousWord))
    ?? mentions[0];
}

/**
 * The key a news mention and a `koncerti.artist_name` can both be reduced to.
 *
 * The two sides are normalised by different functions — the roster by
 * `normalizeArtistText`, which punctuation-splits, and the tour tables by
 * `normalizeArtistIdentity`, which turns `&` into `and`. "Simon & Garfunkel" is
 * therefore `simon garfunkel` in a headline and `simon and garfunkel` in the feed.
 * Dropping the joining `and` on both sides collapses the two without a lookup table.
 */
export function artistMatchKey(value: string | null | undefined): string {
  return normalizeArtistIdentity(value)
    .replace(/\band\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One region an artist is touring, with enough to rank two of them. */
export type LiveArtistRegion = {
  region: string;
  /** Canonical slug from the identity directory — the argument the route takes. */
  slug: string;
  /** Upcoming concerts in this region: the strength of the artist's presence. */
  dates: number;
  /** Earliest upcoming date, so two equal regions break towards the nearer show. */
  nextDate: number;
};

/**
 * Which of an artist's regions to link.
 *
 * The biggest presence wins: an artist with twenty European dates and one US date is
 * a European tour, and that is the page whose schedule a reader is looking for. Ties
 * go to the sooner show, then to the header's region order so the same article always
 * produces the same link.
 */
export function pickArtistRegion(candidates: LiveArtistRegion[]): LiveArtistRegion | null {
  if (candidates.length === 0) return null;

  const orderIndex = (region: string) => {
    const index = TICKET_REGION_ORDER.indexOf(region as (typeof TICKET_REGION_ORDER)[number]);
    return index === -1 ? TICKET_REGION_ORDER.length : index;
  };

  return [...candidates].sort((left, right) => (
    right.dates - left.dates
    || left.nextDate - right.nextDate
    || orderIndex(left.region) - orderIndex(right.region)
    || left.region.localeCompare(right.region)
  ))[0];
}

const getKnownArtistIndex = cache(async (): Promise<ArtistNameIndex> => {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return buildArtistNameIndex([]);

  try {
    return buildArtistNameIndex(await loadKnownArtistNames(supabase));
  } catch (error: unknown) {
    console.warn('Could not load the artist roster for news links:', error);
    return buildArtistNameIndex([]);
  }
});

/**
 * `koncerti` holds ~4,000 rows and a little over 2,600 of them are still ahead.
 * `date` is `timestamptz`, which PostgREST compares correctly against an ISO string.
 *
 * Paged rather than `.limit()`ed: PostgREST answers at most 1,000 rows per response
 * (the project's `db-max-rows`), so a single `limit(6000)` quietly returns a thousand
 * rows and only the first slice of the tour data — which loses whichever artist did
 * not make the cut, not the one who is missing a link.
 */
const LIVE_CONCERT_PAGE_SIZE = 1000;
const LIVE_CONCERT_ROW_LIMIT = 6000;

type ConcertRow = { region: string | null; artist_name: string | null; date: string | null };

type LiveArtistIndex = {
  /** Normalised name → the regions that artist is touring. */
  byName: Map<string, LiveArtistRegion[]>;
};

async function loadUpcomingConcertRows(): Promise<ConcertRow[]> {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return [];

  const today = new Date().toISOString().slice(0, 10);
  const rows: ConcertRow[] = [];

  try {
    for (let from = 0; from < LIVE_CONCERT_ROW_LIMIT; from += LIVE_CONCERT_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('koncerti')
        .select('region, artist_name, date')
        .gte('date', today)
        // A stable sort is what makes offset paging repeatable.
        .order('id', { ascending: true })
        .range(from, from + LIVE_CONCERT_PAGE_SIZE - 1);

      if (error) {
        // A type or operator surprise should cost the link, never the page.
        console.warn('Could not load upcoming concerts for news links:', error.message);
        return rows;
      }

      const batch = (data || []) as ConcertRow[];
      rows.push(...batch);
      if (batch.length < LIVE_CONCERT_PAGE_SIZE) break;
    }

    return rows;
  } catch (error: unknown) {
    console.warn('Could not load upcoming concerts for news links:', error);
    return rows;
  }
}

/**
 * Which region each artist is touring, built once per render.
 *
 * Shared through `cache` because a page that also renders the tickets rail reads the
 * same rows; the lookup itself is a single narrow query, not a full table scan of the
 * concert feed.
 */
const getLiveArtistIndex = cache(async (): Promise<LiveArtistIndex> => {
  const rows = await loadUpcomingConcertRows();
  const byName = new Map<string, LiveArtistRegion[]>();
  if (rows.length === 0) return { byName };

  const directory = await getArtistIdentityDirectory();

  for (const row of rows) {
    const region = row.region?.trim().toLowerCase();
    const artistName = row.artist_name?.trim();
    if (!region || !artistName) continue;
    // Re-checked here even though the query filtered: an unparseable or past date
    // must not advertise a tour that has finished.
    if (!isLiveTourDate(row.date)) continue;

    const key = artistMatchKey(artistName);
    if (!key) continue;

    const date = new Date(row.date as string).getTime();
    const slug = resolveArtistIdentity(artistName, directory).canonicalSlug;

    const regions = byName.get(key) ?? [];
    const existing = regions.find((candidate) => candidate.region === region);

    if (existing) {
      existing.dates += 1;
      if (Number.isFinite(date) && date < existing.nextDate) existing.nextDate = date;
    } else {
      regions.push({ region, slug, dates: 1, nextDate: Number.isFinite(date) ? date : Number.POSITIVE_INFINITY });
    }

    byName.set(key, regions);
  }

  return { byName };
});

interface ResolveNewsArtistLinkInput {
  title?: string | null;
  description?: string | null;
  body?: string | null;
}

/**
 * The profile to link to, or null when the story names no artist or the artist is not
 * touring anywhere right now. There is no fallback to the article's own region: a
 * profile path with no concert rows behind it renders 404.
 */
export async function resolveNewsArtistLink(input: ResolveNewsArtistLinkInput): Promise<NewsArtistLink | null> {
  const text = [input.title, input.description, input.body].filter(Boolean).join('. ');
  if (!text.trim()) return null;

  const mentions = findArtistMentions(text, await getKnownArtistIndex());
  const subject = pickSubjectMention(mentions);
  if (!subject) return null;

  const [index, directory] = await Promise.all([getLiveArtistIndex(), getArtistIdentityDirectory()]);

  /**
   * Two ways in, because a name can arrive as an alias. The mention is already
   * normalised (`fontaines d c`); the row's name reduces to the same key, and the
   * identity directory can also map an alias onto the canonical slug it resolved to.
   */
  const byKey = index.byName.get(artistMatchKey(subject.name));
  const canonicalSlug = resolveArtistIdentity(subject.name, directory).canonicalSlug;

  const candidates = byKey
    ?? Array.from(index.byName.values())
      .flat()
      .filter((candidate) => candidate.slug === canonicalSlug);

  const region = pickArtistRegion(candidates);
  if (!region) return null;

  const data = await getTourPageData(region.region, region.slug);
  if (!data) return null;

  return {
    name: data.profile.canonicalName,
    href: canonicalArtistPath(region.region, data.canonicalSlug),
  };
}
