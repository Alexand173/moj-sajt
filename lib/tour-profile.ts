import { cache } from 'react';
import { getYouTubeVideoId } from '@/lib/news-media';
import { getPublicSupabaseClient } from '@/lib/supabase-public';
import {
  artistMatchKey,
  artistProfilePath,
  getSeedArtistIdentityDirectory,
  looksLikeEventListing,
  mergeTicketRows,
  normalizeArtistIdentity,
  resolveArtistIdentity,
  slugifyArtist,
  type ArtistIdentity,
  type ArtistIdentityDirectory,
  type ArtistTicketGroup,
  type TicketSourceRow,
  type TourProfileContent,
} from '@/lib/tour-profile-core';
import { createFallbackTourProfile, getSeededTourProfile } from '@/lib/tour-profile-seeds';

export {
  artistMatchKey,
  artistProfilePath,
  looksLikeEventListing,
  mergeTicketRows,
  normalizeArtistIdentity,
  resolveArtistIdentity,
  slugifyArtist,
  type ArtistIdentity,
  type ArtistIdentityDirectory,
  type ArtistTicketGroup,
  type TicketSourceRow,
  type TourProfileContent,
};

const TICKET_COLUMNS = 'id, artist_name, image_url, video_url, date, location, city, ticket_link';

type StoredTourProfileRow = {
  canonical_slug: string;
  canonical_name: string;
  profile_data: unknown;
  hero_image_url?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  source_urls?: unknown;
  content_origin?: TourProfileContent['contentOrigin'];
  ai_status?: TourProfileContent['aiStatus'];
  published_at?: string | null;
};

type StoredTourAliasRow = {
  alias_key: string;
  alias_display: string;
  canonical_slug: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isTourProfileContent(value: unknown): value is TourProfileContent {
  if (!isRecord(value)) return false;
  return typeof value.canonicalSlug === 'string'
    && typeof value.canonicalName === 'string'
    && typeof value.tourTitle === 'string'
    && typeof value.seoTitle === 'string'
    && typeof value.seoDescription === 'string'
    && Array.isArray(value.members)
    && Array.isArray(value.venues)
    && Array.isArray(value.events) === false;
}

function mergeProfileRow(row: StoredTourProfileRow): TourProfileContent | null {
  if (!isTourProfileContent(row.profile_data)) return null;

  return {
    ...row.profile_data,
    canonicalSlug: row.canonical_slug || row.profile_data.canonicalSlug,
    canonicalName: row.canonical_name || row.profile_data.canonicalName,
    heroImageUrl: row.hero_image_url || row.profile_data.heroImageUrl,
    seoTitle: row.seo_title || row.profile_data.seoTitle,
    seoDescription: row.seo_description || row.profile_data.seoDescription,
    contentOrigin: row.content_origin || row.profile_data.contentOrigin,
    aiStatus: row.ai_status || row.profile_data.aiStatus,
  };
}

async function loadDirectoryFromSupabase(): Promise<ArtistIdentityDirectory> {
  const directory = getSeedArtistIdentityDirectory();
  const supabase = getPublicSupabaseClient();
  if (!supabase) return directory;

  try {
    const [{ data: profiles }, { data: aliases }] = await Promise.all([
      supabase.from('artist_tour_profiles').select('canonical_slug, canonical_name').not('published_at', 'is', null),
      supabase.from('artist_tour_aliases').select('alias_key, alias_display, canonical_slug'),
    ]);

    const profileBySlug = new Map<string, ArtistIdentity>();
    for (const row of (profiles || []) as Array<Pick<StoredTourProfileRow, 'canonical_slug' | 'canonical_name'>>) {
      const identity = {
        canonicalSlug: row.canonical_slug,
        canonicalName: row.canonical_name,
        aliases: [row.canonical_name],
      } satisfies ArtistIdentity;
      profileBySlug.set(row.canonical_slug, identity);
      directory[normalizeArtistIdentity(row.canonical_name)] = identity;
    }

    for (const alias of (aliases || []) as StoredTourAliasRow[]) {
      const identity = profileBySlug.get(alias.canonical_slug);
      if (identity) {
        identity.aliases.push(alias.alias_display);
        directory[normalizeArtistIdentity(alias.alias_key)] = identity;
      }
    }
  } catch (error) {
    console.warn('Could not load artist tour identity directory:', error);
  }

  return directory;
}

export const getArtistIdentityDirectory = cache(loadDirectoryFromSupabase);

export const getPublishedTourProfileSlugs = cache(async (): Promise<Set<string>> => {
  const slugs = new Set<string>(['metallica']);
  const supabase = getPublicSupabaseClient();
  if (!supabase) return slugs;

  try {
    const { data } = await supabase
      .from('artist_tour_profiles')
      .select('canonical_slug')
      .not('published_at', 'is', null);
    for (const row of (data || []) as Array<{ canonical_slug?: string | null }>) {
      if (row.canonical_slug) slugs.add(row.canonical_slug);
    }
  } catch (error) {
    console.warn('Could not load published tour profile slugs:', error);
  }

  return slugs;
});

export const getTicketGroups = cache(async (regionName: string): Promise<ArtistTicketGroup[]> => {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase
      .from('koncerti')
      .select(TICKET_COLUMNS)
      .ilike('region', regionName);

    if (error || !data) return [];
    const directory = await getArtistIdentityDirectory();
    return mergeTicketRows(data as TicketSourceRow[], directory);
  } catch (error) {
    console.warn(`Could not load ticket profiles for ${regionName}:`, error);
    return [];
  }
});

async function loadStoredProfile(slug: string): Promise<TourProfileContent | null> {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from('artist_tour_profiles')
      .select('canonical_slug, canonical_name, profile_data, hero_image_url, seo_title, seo_description, source_urls, content_origin, ai_status, published_at')
      .eq('canonical_slug', slug)
      .not('published_at', 'is', null)
      .maybeSingle();

    if (error || !data) return null;
    return mergeProfileRow(data as StoredTourProfileRow);
  } catch (error) {
    // The migration is intentionally optional during rollout; seeded profiles still render if the table is absent.
    console.warn(`Could not load stored tour profile ${slug}:`, error);
    return null;
  }
}

export interface ArtistProfileData {
  requestedSlug: string;
  canonicalSlug: string;
  profile: TourProfileContent;
  /** Always present; `events` is empty when nothing is on sale. */
  group: ArtistTicketGroup;
  /** `/artist/<slug>` — the only URL a profile has. */
  pageUrl: string;
  /** Region carrying the largest share of the run; null when there are no dates. */
  regionName: string | null;
  /** Every region with dates, biggest run first. */
  regions: string[];
  hasLiveDates: boolean;
}

/** PostgREST answers at most 1000 rows per response, so this must page. */
const CONCERT_ROW_PAGE = 1000;
/** `koncerti` holds ~4,100 rows; the ceiling is a guard, not a target. */
const CONCERT_ROW_CEILING = 20_000;

export type ArtistConcertRow = TicketSourceRow & { region: string | null };

/**
 * Every concert row, once per request.
 *
 * The profile is region-less, so it needs the artist's dates across all regions at
 * once — a per-region read would mean five queries and would still miss whichever
 * region the reader never visits. Rows carry only the ticket columns, so 4,000 of
 * them cost a few hundred kilobytes.
 */
export const loadArtistConcertRows = cache(async (): Promise<ArtistConcertRow[]> => {
  const supabase = getPublicSupabaseClient();
  if (!supabase) return [];

  const rows: ArtistConcertRow[] = [];

  for (let from = 0; from < CONCERT_ROW_CEILING; from += CONCERT_ROW_PAGE) {
    try {
      const { data, error } = await supabase
        .from('koncerti')
        .select(`${TICKET_COLUMNS}, region`)
        // A stable sort is what makes offset paging repeatable.
        .order('id', { ascending: true })
        .range(from, from + CONCERT_ROW_PAGE - 1);

      if (error) {
        console.warn('Could not load concert rows for artist profiles:', error.message);
        return rows;
      }

      const batch = (data || []) as unknown as ArtistConcertRow[];
      rows.push(...batch);
      if (batch.length < CONCERT_ROW_PAGE) break;
    } catch (error: unknown) {
      console.warn('Could not load concert rows for artist profiles:', error);
      return rows;
    }
  }

  return rows;
});

function eventTimestamp(value: string): number {
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? Number.POSITIVE_INFINITY : timestamp;
}

/**
 * A profile by slug, with no region in the decision.
 *
 * Two things this deliberately does that the region-scoped version could not:
 *
 *   1. It matches rows on `artistMatchKey` as well as the resolved identity, because
 *      a headline and a concert listing normalise the same name differently.
 *   2. It renders a profile that has no dates at all — a published or seeded profile
 *      is a page whether or not the tour is still running, which is the whole point
 *      of moving the region out of the URL.
 */
export const getArtistProfileData = cache(async (requestedSlug: string): Promise<ArtistProfileData | null> => {
  const directory = await getArtistIdentityDirectory();

  const requestedName = decodeURIComponent(requestedSlug).replace(/-/g, ' ');
  const normalizedSlug = normalizeArtistIdentity(requestedName);
  const identity = directory[normalizedSlug] || resolveArtistIdentity(requestedName, directory);

  const canonicalSlug = identity.canonicalSlug || slugifyArtist(requestedName);
  const requestedKey = artistMatchKey(requestedName);

  const rows = await loadArtistConcertRows();
  const mine = rows.filter((row) => {
    if (!row.artist_name) return false;
    if (requestedKey && artistMatchKey(row.artist_name) === requestedKey) return true;
    return resolveArtistIdentity(row.artist_name, directory).canonicalSlug === canonicalSlug;
  });

  const groups = mergeTicketRows(mine, directory);
  const group = groups.find((candidate) => candidate.artist_slug === canonicalSlug) ?? groups[0];

  const storedProfile = await loadStoredProfile(canonicalSlug);
  const seededProfile = getSeededTourProfile(canonicalSlug);
  const profile = storedProfile || seededProfile || (group ? createFallbackTourProfile(group) : null);
  if (!profile) return null;

  const events = [...(group?.events ?? [])].sort((left, right) => eventTimestamp(left.date) - eventTimestamp(right.date));

  const regionCounts = new Map<string, number>();
  for (const row of mine) {
    const region = row.region?.trim().toLowerCase();
    if (region) regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
  }
  const regions = Array.from(regionCounts.entries())
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([region]) => region);

  const resolvedProfile = group?.image_url
    ? { ...profile, heroImageUrl: group.image_url }
    : profile;

  return {
    requestedSlug,
    canonicalSlug: resolvedProfile.canonicalSlug,
    profile: resolvedProfile,
    group: {
      artist_key: resolvedProfile.canonicalSlug,
      artist_name: resolvedProfile.canonicalName,
      artist_slug: resolvedProfile.canonicalSlug,
      image_url: group?.image_url || resolvedProfile.heroImageUrl || '',
      video_url: group?.video_url ?? null,
      events,
    },
    pageUrl: artistProfilePath(resolvedProfile.canonicalSlug),
    regionName: regions[0] ?? null,
    regions,
    hasLiveDates: events.some((event) => isLiveTourDate(event.date)),
  };
});

/**
 * A concert date counts as live when it is today or later. An unparseable date is
 * treated as live so a formatting change in the scraper never silently de-indexes
 * a real tour.
 */
export function isLiveTourDate(value: string | null | undefined, now: Date = new Date()): boolean {
  if (!value) return false;

  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return true;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return timestamp >= startOfToday;
}

/**
 * True when the group still has a date on sale. Artist profiles are indexable on
 * that basis: once the whole run has played out the page keeps existing for
 * readers but stops advertising itself to search engines.
 */
export function hasLiveTourDates(group: ArtistTicketGroup, now: Date = new Date()): boolean {
  return group.events.some((event) => isLiveTourDate(event.date, now));
}

export function getProfileVideoId(profile: TourProfileContent): string | null {
  return getYouTubeVideoId(profile.freshMusicVideoId ? `https://youtu.be/${profile.freshMusicVideoId}` : null);
}
