import type { RegionSlug } from '@/lib/site-structure';

/**
 * Which site region a country belongs to, and whether an event is a music
 * festival at all.
 *
 * Both questions used to be answered inside `app/api/sync-festivals`, badly: the
 * route stored `region = countryCode.toLowerCase()` — so the site held `gb`, `it`,
 * `ch` and `mx` pages that none of the six region links could ever reach — and its
 * only filter was a keyword list plus "has at least one attraction". That let in a
 * psychic medium show, Bob Dylan VIP ticket bundles and a dinosaur exhibition.
 *
 * The refresh script and the route now share this module, so a manual sync cannot
 * reintroduce either defect.
 */

/**
 * Country → region. Anything absent falls to `world`, which is the honest home for
 * a festival the site has no region page for.
 */
export const COUNTRY_TO_REGION: Record<string, RegionSlug> = {
  us: 'us',
  ca: 'us',

  gb: 'uk',
  ie: 'uk',

  de: 'europa', fr: 'europa', it: 'europa', es: 'europa', pl: 'europa',
  nl: 'europa', be: 'europa', at: 'europa', ch: 'europa', se: 'europa',
  no: 'europa', dk: 'europa', fi: 'europa', pt: 'europa', cz: 'europa',
  sk: 'europa', hu: 'europa', ro: 'europa', bg: 'europa', hr: 'europa',
  si: 'europa', rs: 'europa', ba: 'europa', mk: 'europa', al: 'europa',
  gr: 'europa', lt: 'europa', lv: 'europa', ee: 'europa', ua: 'europa',

  mx: 'latino', br: 'latino', ar: 'latino', cl: 'latino', co: 'latino',
  pe: 'latino', uy: 'latino', py: 'latino', ec: 'latino', ve: 'latino',

  jp: 'asia', kr: 'asia', cn: 'asia', in: 'asia', sg: 'asia', th: 'asia',
  id: 'asia', my: 'asia', ph: 'asia', tw: 'asia', hk: 'asia', vn: 'asia',
};

/** Countries the refresh sweeps. `world` absorbs the rest. */
export const REFRESH_COUNTRIES = [
  ...Object.keys(COUNTRY_TO_REGION),
  'au', 'nz', 'za',
] as const;

export function foldRegion(countryCode: string | null | undefined): RegionSlug {
  const code = (countryCode || '').trim().toLowerCase();
  return COUNTRY_TO_REGION[code] ?? 'world';
}

/**
 * Vocabulary that marks a non-music event. Ticketmaster's `festival`
 * classification is a catch-all: an upcoming-only sweep of GB returns 852
 * "festivals", most of them Christmas markets, shopping fairs and Santa workshops.
 */
const NON_MUSIC_PATTERNS: RegExp[] = [
  /\bchristmas market\b/i,
  /\bsanta\b/i,
  /\bworkshop\b/i,
  /\bshopping\b/i,
  /\bjurassic\b/i,
  /\bdinosaur\b/i,
  /\bglow holiday\b/i,
  /\b(?:food|wine|beer|chili|cheese|coffee|taco|barbecue|bbq)\s+(?:and\s+\w+\s+)?festival\b/i,
  /\bcomedy\b/i,
  /\bbingo\b/i,
  /\bquiz\b/i,
  /\bbrunch\b/i,
  /\bcruise\b/i,
  /\btattoo\b/i,
  /\bwellness\b/i,
  /\bcraft beer\b/i,
  /\bpsychic\b/i,
  /\bmedium\b/i,
  /\b(?:chinese new year|awards?) gala\b/i,
  /\bdance show\b/i,
  /\bjob fair\b/i,
  /\bexpo\b/i,
  /\bconvention\b/i,
  /\bvip ticket\b/i,
  /\bticket experience\b/i,
  /\bsuite package\b/i,
  /\bvenue premium\b/i,
  /\blive lounge\b/i,
  /\bparking\b/i,
  /\bcine\b/i,
  /\bfilm festival\b/i,
  /\bchristmas\b/i,
  /\bdrag (?:concert|show|brunch)\b/i,
  /\bkaraoke\b/i,
  /\bcosplay\b/i,
  /\bnight market\b/i,
  /\billuminated\b/i,
  /*
   * "Party" and "gala" are deliberately absent. Kilby Block Party and Gala Festival
   * are real festivals, and the structural rule (named festival, or five-plus acts)
   * already refuses the club nights those words were meant to catch.
   */
  /\bnye\b/i,
  /\bnew year/i,
  /\bhalloween\b/i,
  /\b(?:whisky|whiskey|gin|rum|vodka|tequila|spirits|cider)\b/i,
  /\ball[- ]access pass\b/i,
  /\bpalcos\b/i,
  /\bcadeiras\b/i,
  /\barquibancadas\b/i,
  /\bfrisas\b/i,
  /\bseason pass\b/i,
  /\b(?:meet|greet)\b/i,
];

/** Words that do count as music evidence when the classification is thin. */
const MUSIC_WORDS = /\b(?:music|live|concert|tour|festival|metal|rock|pop|rap|hip[- ]?hop|jazz|techno|house|edm|dj|orchestra|symphon|band|choir|acoustic|punk|reggae|salsa|folk|country|indie|electronic)\b/i;

/**
 * The separator before a variant suffix, written as escapes rather than pasted
 * glyphs: `\u2013` is an en dash and `\u2014` an em dash, and Ticketmaster uses
 * both — `KAKTUS FESTIVAL \u2014 FRIDAY` slipped past a class holding only the
 * hyphen and the en dash, which kept re-inserting that festival on every run.
 */
const VARIANT_SEPARATOR = '[-\\u2013\\u2014|:]';

/** Ticket variants of one festival share a name up to a suffix like " (Palcos)". */
const VARIANT_SUFFIX = new RegExp(
  // "Early bird" is a ticket phase rather than a festival, so it collapses like one:
  // `KAKTUS FESTIVAL \u2014 EARLY BIRD WEEKEND` is the same festival as `KAKTUS FESTIVAL`.
  `\\s*(?:${VARIANT_SEPARATOR}\\s*)?(?:official\\s+)?(?:vip\\s+)?(?:all[- ]access(?:\\s+pass)?|early[- ]bird(?:\\s+(?:weekend|pass|tickets?))?|tickets?|packages?|pass(?:es)?|suites?|palcos?|cadeiras?|arquibancadas?|frisas?|camping|parking)\\b.*$`,
  'i',
);

/**
 * One festival sold as several days: `Heroes Festival 2027 - Opening Day`,
 * `… - Weekend`, `… - Freitag`, `… - Session 1`. Left alone they become three rows
 * for one event, which is exactly what the old import produced.
 */
const DAY_SEGMENT_SUFFIX = new RegExp(
  `\\s*${VARIANT_SEPARATOR}\\s*(?:opening day|closing day|day \\d+|\\d+st day|\\d+nd day|\\d+rd day|weekend|weekday|thursday|friday|saturday|sunday|donnerstag|freitag|samstag|sonntag|session \\d+)\\b.*$`,
  'i',
);

export type TicketmasterFestivalEvent = {
  name?: string | null;
  info?: string | null;
  pleaseNote?: string | null;
  url?: string | null;
  dates?: { start?: { localDate?: string | null } | null; end?: { localDate?: string | null } | null } | null;
  classifications?: Array<{
    segment?: { name?: string | null } | null;
    genre?: { name?: string | null } | null;
  }> | null;
  _embedded?: {
    attractions?: Array<{ name?: string | null }> | null;
    venues?: Array<{ name?: string | null; city?: { name?: string | null } | null }> | null;
    videos?: Array<{ id?: string | null }> | null;
  } | null;
  images?: Array<{ url?: string | null }> | null;
};

/**
 * Ticket tiers named as if they were the festival. `Individual General Vive
 * Latino 2027` and `Pre-carga Digicash` are rows in a ticketing system, not events,
 * and they arrive as separate "festivals" because that is how the seller lists them.
 */
const TICKET_TIER_PREFIX = /^(?:individual|pre-?carga|pre-?venta|presale|pre sale|boleto|entrada|ingresso|ticket|entrance|voucher|cashless|abono|abbonamento|passe|combo|bundle)\b/i;

export type FestivalGateResult =
  | { ok: true }
  | { ok: false; reason: 'no-name' | 'no-date' | 'no-link' | 'no-attraction' | 'ticket-tier' | 'non-music' | 'not-a-festival' | 'no-music-evidence' };

/**
 * The gate, in the order that costs the least: an event with no date or no ticket
 * link cannot be published at all, so it is refused before any text is read.
 */
export function judgeFestival(event: TicketmasterFestivalEvent): FestivalGateResult {
  const name = event.name?.trim();
  if (!name) return { ok: false, reason: 'no-name' };

  const date = event.dates?.start?.localDate?.trim();
  if (!date) return { ok: false, reason: 'no-date' };

  const link = event.url?.trim();
  if (!link) return { ok: false, reason: 'no-link' };

  if (TICKET_TIER_PREFIX.test(name)) return { ok: false, reason: 'ticket-tier' };

  const attractions = (event._embedded?.attractions ?? [])
    .map((attraction) => attraction.name?.trim())
    .filter((value): value is string => Boolean(value));

  if (attractions.length === 0) return { ok: false, reason: 'no-attraction' };

  const text = [name, event.info, event.pleaseNote, ...attractions].filter(Boolean).join(' ');
  if (NON_MUSIC_PATTERNS.some((pattern) => pattern.test(text))) {
    return { ok: false, reason: 'non-music' };
  }

  /**
   * A festival is more than one act on one night.
   *
   * Keyword lists alone could not hold this line: the first sweeps still admitted
   * "Earlybirds Club", "Day Fever", "Live Jazz from the Piano Bar" and a pair of
   * Celtic Connections gigs, because one attraction plus a music word was enough.
   * The structure is the signal — a festival either says so in its name ("Fest",
   * "Festival", "Festa", "Festiv…") or bills a festival-sized card of five or more
   * distinct acts, which is how Spilt Milk, EXIT or Sziget arrive.
   *
   * The threshold deliberately loses a few small single-day festivals. That is the
   * right trade: a guide with 200 festivals is worth more than one with 900 club
   * nights in it.
   */
  const distinctAttractions = new Set(attractions.map((attraction) => attraction.toLowerCase())).size;
  const namedFestival = /\bfest(?:ival|a|iv\w*)?\b/i.test(name);

  if (!namedFestival && distinctAttractions < 5) {
    return { ok: false, reason: 'not-a-festival' };
  }

  // Ticketmaster usually carries a Music segment; when it does not, a music word in
  // the name or in an attraction is the remaining evidence we accept.
  const segments = (event.classifications ?? [])
    .map((classification) => classification.segment?.name?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value));

  if (segments.includes('music')) return { ok: true };
  if (MUSIC_WORDS.test(text)) return { ok: true };

  return { ok: false, reason: 'no-music-evidence' };
}

/**
 * The name-only half of the gate, for rows already in the table.
 *
 * A stored row cannot be re-judged from a live event: the event is gone. But the
 * vocabulary and the ticket-tier prefix are visible in the name alone, which is
 * enough to clear out what an earlier import let in — a psychic medium show, VIP
 * ticket bundles, a dinosaur exhibition.
 */
export function isNonMusicFestivalName(name: string): boolean {
  return NON_MUSIC_PATTERNS.some((pattern) => pattern.test(name)) || TICKET_TIER_PREFIX.test(name);
}

/** `Rio Carnaval 2027 - Palcos (Grupo Especial)` → `Rio Carnaval 2027`. */
export function normalizeFestivalName(name: string): string {
  const normalized = name
    .replace(DAY_SEGMENT_SUFFIX, '')
    .replace(VARIANT_SUFFIX, '')
    .replace(/\s+/g, ' ')
    .trim();

  return normalized || name.trim();
}

export type FestivalCandidate = {
  name: string;
  region: RegionSlug;
  country: string;
  date_start: string;
  date_end: string | null;
  location: string;
  tickets_url: string;
  description: string | null;
  lineup: string[];
  image_url: string[];
  video_id: string | null;
};

/** Map a passing event onto the columns the `festivals` table holds. */
export function toFestivalCandidate(event: TicketmasterFestivalEvent, country: string): FestivalCandidate | null {
  if (!judgeFestival(event).ok) return null;

  const name = normalizeFestivalName(event.name || '');
  const dateStart = event.dates?.start?.localDate?.trim();
  const ticketsUrl = event.url?.trim();
  if (!name || !dateStart || !ticketsUrl) return null;

  const attractions = (event._embedded?.attractions ?? [])
    .map((attraction) => attraction.name?.trim())
    .filter((value): value is string => Boolean(value));

  const venue = event._embedded?.venues?.[0];

  return {
    name,
    region: foldRegion(country),
    country: country.toLowerCase(),
    date_start: dateStart,
    date_end: event.dates?.end?.localDate?.trim() || null,
    location: venue?.name?.trim() || venue?.city?.name?.trim() || 'TBA',
    tickets_url: ticketsUrl,
    description: event.info?.trim() || null,
    lineup: attractions,
    image_url: (event.images ?? [])
      .map((image) => image.url?.trim())
      .filter((value): value is string => Boolean(value))
      .slice(0, 5),
    video_id: event._embedded?.videos?.[0]?.id?.trim() || null,
  };
}
