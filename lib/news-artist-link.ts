import { cache } from 'react';
import {
  buildArtistNameIndex,
  findArtistMentions,
  loadKnownArtistNames,
  type ArtistMention,
  type ArtistNameIndex,
} from '@/lib/news-artists';
import { getPublicSupabaseClient } from '@/lib/supabase-public';
import { getArtistProfileData, slugifyArtist } from '@/lib/tour-profile';

/**
 * The artist a news story is about, and the profile it links to.
 *
 * News lost its connection to artists: an article carried no entity metadata, no
 * `about` in its schema, and nothing on the page pointed at a profile. The
 * vocabulary was already here — the same roster the relevance gate uses (chart and
 * tour names) can say who a headline is about — but it was never used for publishing.
 *
 * Two rules keep this honest:
 *
 *   1. The mention is only a candidate. The subject of the story is preferred over a
 *      name that merely appears: "Opened for Frank Sinatra" names a legacy artist and
 *      is somebody else's obituary, which is why `findArtistMentions` reports the
 *      preceding word.
 *   2. The profile has to exist. `getArtistProfileData` returns null when there is no
 *      stored, seeded or concert-derived profile, so a link is never emitted to a URL
 *      that 404s.
 *
 * The region no longer appears anywhere in this decision: the profile is
 * `/artist/<slug>` and lists every city the artist is playing, so an article filed
 * under `us` about a band touring the UK links the same page as one filed under `uk`.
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

interface ResolveNewsArtistLinkInput {
  title?: string | null;
  description?: string | null;
  body?: string | null;
}

/**
 * The profile to link to, or null when the story names no artist, or the artist has
 * no profile at all.
 */
export async function resolveNewsArtistLink(input: ResolveNewsArtistLinkInput): Promise<NewsArtistLink | null> {
  const text = [input.title, input.description, input.body].filter(Boolean).join('. ');
  if (!text.trim()) return null;

  const mentions = findArtistMentions(text, await getKnownArtistIndex());
  const subject = pickSubjectMention(mentions);
  if (!subject) return null;

  // The mention is normalised (`fontaines d c`), and the route takes a slug, so the
  // spaces become dashes; `getArtistProfileData` matches the name either way.
  const data = await getArtistProfileData(slugifyArtist(subject.name));
  if (!data) return null;

  return { name: data.profile.canonicalName, href: data.pageUrl };
}
