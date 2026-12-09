import { describe, expect, it } from 'vitest';
import { artistMatchKey, pickArtistRegion, pickSubjectMention } from '@/lib/news-artist-link';
import type { ArtistMention } from '@/lib/news-artists';

/**
 * Which name in a story is the story *about*.
 *
 * `findArtistMentions` reports every known artist a text names, with the preceding
 * word, because a name after "for" or "featuring" is a mention rather than a
 * subject: "Tom Dreesen, Stand-Up Comedian Who Opened for Frank Sinatra" is not a
 * Frank Sinatra story. The resolver must prefer the subject, or the article would
 * link — and emit `about` — for the wrong artist.
 */

const mention = (name: string, previousWord: string | null = null): ArtistMention => ({
  name,
  previousWord,
  singleToken: !name.includes(' '),
});

describe('pickSubjectMention', () => {
  it('takes the leading name when the story opens with it', () => {
    expect(pickSubjectMention([mention('deftones')])?.name).toBe('deftones');
  });

  it('skips a name introduced by "for", "with" or "featuring"', () => {
    const picked = pickSubjectMention([
      mention('frank sinatra', 'for'),
      mention('deftones', 'with'),
      mention('team sleep', null),
    ]);

    expect(picked?.name).toBe('team sleep');
  });

  it('skips the support act in "opens for" copy', () => {
    expect(pickSubjectMention([mention('turnstile', 'opens'), mention('idles')])?.name).toBe('idles');
  });

  it('falls back to the first mention when every name is a mention', () => {
    expect(pickSubjectMention([mention('a', 'for'), mention('b', 'with')])?.name).toBe('a');
  });

  it('returns null for no mentions at all', () => {
    expect(pickSubjectMention([])).toBeNull();
  });
});

/**
 * Cross-table name matching.
 *
 * A headline is normalised by `normalizeArtistText` and a concert row by
 * `normalizeArtistIdentity`, and the two disagree about `&`: "Simon & Garfunkel" is
 * `simon garfunkel` on one side and `simon and garfunkel` on the other. Both sides go
 * through `artistMatchKey`, so the joining `and` has to disappear from both.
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
 * Which region to link.
 *
 * A profile path is region-scoped, so a band touring Europe and the US has two
 * profiles. The link should point at the tour the reader is looking for, and must not
 * flip between renders: an article renders the same link every time it is requested.
 */
describe('pickArtistRegion', () => {
  const region = (name: string, dates: number, nextDate: number) => ({
    region: name,
    slug: 'some-band',
    dates,
    nextDate,
  });

  it('prefers the region with the bigger tour', () => {
    expect(pickArtistRegion([region('us', 1, 100), region('europa', 20, 900)])?.region).toBe('europa');
  });

  it('breaks a tie towards the sooner show', () => {
    expect(pickArtistRegion([region('europa', 4, 900), region('us', 4, 100)])?.region).toBe('us');
  });

  it('breaks a full tie by the header region order', () => {
    expect(pickArtistRegion([region('world', 2, 100), region('us', 2, 100)])?.region).toBe('us');
  });

  it('returns null when the artist is touring nowhere', () => {
    expect(pickArtistRegion([])).toBeNull();
  });
});
