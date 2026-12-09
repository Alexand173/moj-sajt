import { describe, expect, it } from 'vitest';
import { pickSubjectMention } from '@/lib/news-artist-link';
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
