import type { GroupedConcert } from '@/components/ticket-types';

export type TourContentOrigin = 'seeded' | 'supabase' | 'openai-reviewed';
export type TourAiStatus = 'pending' | 'generated' | 'reviewed' | 'rejected';
export type TourImageLicense = 'artist-owned' | 'wikimedia-commons' | 'editorial-source' | 'supabase-source';

export interface TourProfileMember {
  name: string;
  role: string;
  bio: string;
  imageUrl: string;
  imageAlt: string;
  imageSourceUrl: string;
  imageSourceName: string;
  license: TourImageLicense;
}

export interface TourSong {
  title: string;
  note: string;
  year?: number;
  sourceUrl?: string;
}

export interface TourAlbum {
  title: string;
  year: number;
  highlight: string;
  sourceUrl?: string;
}

export interface TourAward {
  title: string;
  year?: number;
  note: string;
  sourceUrl?: string;
}

export interface TourVenue {
  name: string;
  city: string;
  capacity?: string;
  info: string;
  imageUrl?: string;
  imageSourceUrl?: string;
  imageSourceName?: string;
}

export interface TourMerchItem {
  name: string;
  type: string;
  priceLabel: string;
  imageUrl?: string;
  purchaseUrl?: string;
}

export interface TourProfileContent {
  canonicalSlug: string;
  canonicalName: string;
  aliases: string[];
  tourTitle: string;
  tagline: string;
  heroImageUrl: string;
  galleryImageUrls: string[];
  bio: string;
  moreAbout: string[];
  members: TourProfileMember[];
  freshMusicVideoId?: string;
  interviewVideoId?: string;
  interviewSearchUrl: string;
  interviewText: string[];
  popularSongs: TourSong[];
  albums: TourAlbum[];
  awards: TourAward[];
  venues: TourVenue[];
  merch: TourMerchItem[];
  seoTitle: string;
  seoDescription: string;
  sourceUrls: string[];
  contentOrigin: TourContentOrigin;
  aiStatus: TourAiStatus;
}

export interface ArtistIdentity {
  canonicalSlug: string;
  canonicalName: string;
  aliases: string[];
}

export type ArtistIdentityDirectory = Record<string, ArtistIdentity>;

export interface TicketSourceRow {
  id: string;
  artist_name: string;
  image_url: string;
  video_url?: string | null;
  date: string;
  location: string;
  city?: string | null;
  ticket_link?: string | null;
}

export interface ArtistTicketGroup extends GroupedConcert {
  artist_slug: string;
}

const METALLICA_ALIASES = [
  'metallica',
  'metallica life burns faster',
  'metallica life burns faster at sphere in las vegas',
  'metallica 2 day ticket',
  'metallica 2 day ticket cannot split by day',
  'metallica 2 day ticket 2 4 27 2 6 27 cannot split by day',
  'metallica 2 day ticket 2 18 27 2 20 27 cannot split by day',
];

export function normalizeArtistIdentity(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function slugifyArtist(value: string): string {
  return normalizeArtistIdentity(value).replace(/\s+/g, '-');
}

export function getSeedArtistIdentityDirectory(): ArtistIdentityDirectory {
  const identity: ArtistIdentity = {
    canonicalSlug: 'metallica',
    canonicalName: 'Metallica',
    aliases: METALLICA_ALIASES,
  };

  return Object.fromEntries(METALLICA_ALIASES.map((alias) => [alias, identity]));
}

export function resolveArtistIdentity(
  rawName: string,
  directory: ArtistIdentityDirectory = getSeedArtistIdentityDirectory(),
): ArtistIdentity {
  const normalized = normalizeArtistIdentity(rawName);
  const directMatch = directory[normalized];
  if (directMatch) return directMatch;

  if (normalized === 'metallica' || normalized.startsWith('metallica ')) {
    const metallica = getSeedArtistIdentityDirectory().metallica;
    return metallica;
  }

  const canonicalName = rawName.trim() || 'Unknown artist';
  return {
    canonicalSlug: slugifyArtist(canonicalName),
    canonicalName,
    aliases: [normalized || canonicalName],
  };
}

/**
 * The one URL an artist profile has.
 *
 * It used to be `/tickets/<region>/artist/<slug>`, which made the same artist three
 * different pages depending on which region a link happened to point at, and made a
 * profile disappear the moment its tour left that region. The region is a property of
 * a *date*, not of the artist, so the profile is region-less and lists every city it
 * knows about.
 */
export function artistProfilePath(artistSlug: string): string {
  return `/artist/${encodeURIComponent(artistSlug)}`;
}

/**
 * Is this a person or a ticket listing?
 *
 * `koncerti.artist_name` is scraped from ticket pages, so it sometimes holds the
 * event title instead of the act:
 *
 *   101 Voices - Depeche Mode Special Tribute (Logen Seat)
 *   Bryson Tiller - Venue Premium Tickets
 *   Gregory Porter Official BJCC Ticket + Hotel Packages
 *   Kings of Leon - Live at the Domain
 *
 * Those rows used to be indistinguishable from an artist, because they only ever
 * appeared inside a region's concert list. As profile URLs they become pages —
 * and with live dates behind them, indexable ones. This is deliberately narrower
 * than `isIndexableArtistName` in `lib/news-artists`: that guard rejects any digit,
 * which would also drop Blink-182, U2 and 50 Cent.
 */
const EVENT_LISTING_VOCABULARY = /\b(?:tickets?|venue premium|packages?|hotel|cannot split|special tribute|live at|presents|in concert|concerts?|residency|seats?|tours?|festivals?|conducts|christmas concert)\b/i;

export function looksLikeEventListing(rawName: string | null | undefined): boolean {
  const normalized = normalizeArtistIdentity(rawName);
  if (!normalized) return true;

  // A real act is short. "Beykoz Kundura'da Bir Akşamüstü Konser Serisi · Coşkun
  // Karademir Trio" is a night, not a band.
  if (normalized.split(' ').length > 6) return true;

  return EVENT_LISTING_VOCABULARY.test(rawName || '');
}

/**
 * The key a name from two different tables can both be reduced to.
 *
 * Headline copy is normalised by `normalizeArtistText` (punctuation splits) and
 * `koncerti.artist_name` by `normalizeArtistIdentity` (`&` becomes `and`), so
 * "Simon & Garfunkel" arrives as `simon garfunkel` on one side and
 * `simon and garfunkel` on the other — and their slugs diverge
 * (`simon-garfunkel` vs `simon-and-garfunkel`). Dropping the joining `and` on both
 * sides matches them without a lookup table.
 */
export function artistMatchKey(value: string | null | undefined): string {
  return normalizeArtistIdentity(value)
    .replace(/\band\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeTicketRows(
  rows: TicketSourceRow[],
  directory: ArtistIdentityDirectory = getSeedArtistIdentityDirectory(),
): ArtistTicketGroup[] {
  const groups = new Map<string, ArtistTicketGroup>();

  for (const row of rows) {
    const identity = resolveArtistIdentity(row.artist_name, directory);
    const current = groups.get(identity.canonicalSlug);

    if (!current) {
      groups.set(identity.canonicalSlug, {
        artist_key: identity.canonicalSlug,
        artist_name: identity.canonicalName,
        artist_slug: identity.canonicalSlug,
        image_url: row.image_url || '',
        video_url: row.video_url || null,
        events: [{
          id: row.id,
          date: row.date,
          location: row.location,
          city: row.city,
          ticket_link: row.ticket_link,
        }],
      });
      continue;
    }

    if (!current.image_url && row.image_url) current.image_url = row.image_url;
    if (!current.video_url && row.video_url) current.video_url = row.video_url;

    const eventExists = current.events.some((event) => event.id === row.id);
    if (!eventExists) {
      current.events.push({
        id: row.id,
        date: row.date,
        location: row.location,
        city: row.city,
        ticket_link: row.ticket_link,
      });
    }
  }

  return Array.from(groups.values());
}
