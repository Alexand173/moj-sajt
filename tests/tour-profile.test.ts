import { describe, expect, it } from 'vitest';
import {
  artistMatchKey,
  artistProfilePath,
  looksLikeEventListing,
  mergeTicketRows,
  normalizeArtistIdentity,
  resolveArtistIdentity,
  slugifyArtist,
} from '@/lib/tour-profile';

describe('tour profile identity resolution', () => {
  it('normalizes punctuation and ampersands consistently', () => {
    expect(normalizeArtistIdentity('Metallica: Life Burns Faster')).toBe('metallica life burns faster');
    expect(normalizeArtistIdentity('AC/DC & Friends')).toBe('ac dc and friends');
    expect(slugifyArtist('The Weeknd')).toBe('the-weeknd');
  });

  it('resolves Metallica tour-title variants to one canonical artist', () => {
    const identity = resolveArtistIdentity('Metallica 2-Day Ticket (2/4/27 & 2/6/27) Cannot Split By Day');
    expect(identity.canonicalSlug).toBe('metallica');
    expect(identity.canonicalName).toBe('Metallica');
  });

  it('merges duplicate artist labels without losing event rows', () => {
    const groups = mergeTicketRows([
      { id: 'one', artist_name: 'Metallica: Life Burns Faster', image_url: 'hero.jpg', video_url: null, date: '2027-02-04', location: 'Soldier Field, Chicago', city: 'Chicago', ticket_link: 'https://ticketmaster.com/one' },
      { id: 'two', artist_name: 'Metallica 2-Day Ticket', image_url: '', video_url: 'https://youtu.be/AAAAAAAAAAA', date: '2027-02-06', location: 'Soldier Field, Chicago', city: 'Chicago', ticket_link: 'https://ticketmaster.com/two' },
      { id: 'two', artist_name: 'Metallica', image_url: '', video_url: null, date: '2027-02-06', location: 'Soldier Field, Chicago', city: 'Chicago', ticket_link: 'https://ticketmaster.com/two' },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].artist_slug).toBe('metallica');
    expect(groups[0].events).toHaveLength(2);
    expect(groups[0].image_url).toBe('hero.jpg');
    expect(groups[0].video_url).toBe('https://youtu.be/AAAAAAAAAAA');
  });
});

/**
 * One URL per artist.
 *
 * The route used to be `/tickets/<region>/artist/<slug>`, so links, sitemaps and news
 * articles each had to pick a region — and a link written for one region was a
 * different page from the same artist in another.
 */
describe('artistProfilePath', () => {
  it('is region-less', () => {
    expect(artistProfilePath('deftones')).toBe('/artist/deftones');
  });

  it('escapes a slug rather than emitting a broken path', () => {
    expect(artistProfilePath('ac/dc')).toBe('/artist/ac%2Fdc');
  });
});

/**
 * Cross-table name matching.
 *
 * A headline is normalised by `normalizeArtistText` (punctuation splits) and a concert
 * row by `normalizeArtistIdentity` (`&` becomes `and`), so "Simon & Garfunkel" is
 * `simon garfunkel` on one side and `simon and garfunkel` on the other — and their
 * slugs diverge. Both sides go through `artistMatchKey`, so the joining `and` has to
 * disappear from both.
 */
describe('artistMatchKey', () => {
  it('collapses the two normalisers onto one key', () => {
    expect(artistMatchKey('Simon & Garfunkel')).toBe('simon garfunkel');
    expect(artistMatchKey('simon and garfunkel')).toBe('simon garfunkel');
    expect(artistMatchKey('Earth, Wind & Fire')).toBe('earth wind fire');
  });

  it('strips accents rather than splitting the name on them', () => {
    expect(artistMatchKey('Rosalía')).toBe('rosalia');
    expect(artistMatchKey('JAŸ-Z')).toBe('jay z');
  });

  it('returns an empty key for nothing at all', () => {
    expect(artistMatchKey(null)).toBe('');
    expect(artistMatchKey('   ')).toBe('');
  });
});

/**
 * Ticket pages name events, not only acts.
 *
 * `koncerti.artist_name` is scraped, so it holds things like "Kings of Leon - Live at
 * the Domain" and "Bryson Tiller - Venue Premium Tickets" beside the artist. Those rows
 * used to be invisible — they only appeared inside a region's concert list — but as
 * profile URLs each one is a thin page, and with a live date behind it an *indexable*
 * one. The guard is deliberately narrower than the news roster's
 * `isIndexableArtistName`, which rejects any digit and would drop Blink-182 and U2.
 */
describe('looksLikeEventListing', () => {
  it('catches ticket and package wording', () => {
    expect(looksLikeEventListing('Bryson Tiller - Venue Premium Tickets')).toBe(true);
    expect(looksLikeEventListing('Gregory Porter Official BJCC Ticket + Hotel Packages')).toBe(true);
    expect(looksLikeEventListing('Kings of Leon - Live at the Domain')).toBe(true);
  });

  it('catches a long event title that names no act', () => {
    expect(looksLikeEventListing('Beykoz Kundura da Bir Akşamüstü Konser Serisi Coşkun Karademir Trio')).toBe(true);
  });

  it('catches tour and concert wording that wraps a name', () => {
    expect(looksLikeEventListing('29th Dave Koz Christmas Tour 2026')).toBe(true);
    expect(looksLikeEventListing('Morgan State University Choir Christmas Concert')).toBe(true);
    expect(looksLikeEventListing('Zubin Mehta Conducts Sibelius and Dvorak')).toBe(true);
    expect(looksLikeEventListing('Slam Dunk Festival 2027 North')).toBe(true);
  });

  it('keeps real names, digits and short titles included', () => {
    expect(looksLikeEventListing('Blink-182')).toBe(false);
    expect(looksLikeEventListing('Fontaines D.C.')).toBe(false);
    expect(looksLikeEventListing('Simon & Garfunkel')).toBe(false);
    expect(looksLikeEventListing('Bring Me the Horizon')).toBe(false);
  });

  it('treats an empty name as nothing to index', () => {
    expect(looksLikeEventListing(null)).toBe(true);
    expect(looksLikeEventListing('  ')).toBe(true);
  });
});
