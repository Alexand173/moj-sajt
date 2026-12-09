import { describe, expect, it } from 'vitest';
import {
  foldRegion,
  isNonMusicFestivalName,
  judgeFestival,
  normalizeFestivalName,
  toFestivalCandidate,
  type TicketmasterFestivalEvent,
} from '@/lib/festival-relevance';

/**
 * The gate that keeps the festival guide to music festivals.
 *
 * Every case below is a real event Ticketmaster returned for
 * `classificationName=festival`: its classification is a catch-all, so the gate
 * carries the whole burden of deciding what a festival is.
 */

function event(overrides: Partial<TicketmasterFestivalEvent>): TicketmasterFestivalEvent {
  return {
    name: 'Some Festival',
    url: 'https://example.com/tickets',
    dates: { start: { localDate: '2027-06-01' } },
    classifications: [{ segment: { name: 'Music' } }],
    _embedded: {
      attractions: [{ name: 'Act One' }],
      venues: [{ name: 'Big Field', city: { name: 'Berlin' } }],
    },
    ...overrides,
  };
}

describe('foldRegion', () => {
  it('folds countries into the six site regions', () => {
    expect(foldRegion('gb')).toBe('uk');
    expect(foldRegion('us')).toBe('us');
    expect(foldRegion('ca')).toBe('us');
    expect(foldRegion('it')).toBe('europa');
    expect(foldRegion('mx')).toBe('latino');
    expect(foldRegion('jp')).toBe('asia');
  });

  it('sends everything else to world rather than inventing a region page', () => {
    expect(foldRegion('au')).toBe('world');
    expect(foldRegion('zz')).toBe('world');
    expect(foldRegion(null)).toBe('world');
  });
});

/** A festival-sized card: the structural rule needs five distinct acts by name. */
const FULL_CARD = {
  attractions: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }],
  venues: [{ name: 'Big Field' }],
};

describe('judgeFestival', () => {
  it('accepts a music festival with a date and a link', () => {
    expect(judgeFestival(event({ name: 'Lollapalooza Berlin 2027', _embedded: FULL_CARD }))).toEqual({ ok: true });
  });

  it('refuses an event with no ticket link, because the page needs one', () => {
    expect(judgeFestival(event({ url: null }))).toEqual({ ok: false, reason: 'no-link' });
  });

  it('refuses an event with no date', () => {
    expect(judgeFestival(event({ dates: { start: { localDate: null } } }))).toEqual({ ok: false, reason: 'no-date' });
  });

  it('refuses an event with no named act', () => {
    expect(judgeFestival(event({ _embedded: { attractions: [] } }))).toEqual({ ok: false, reason: 'no-attraction' });
  });

  it('refuses ticket tiers listed as events', () => {
    for (const name of [
      'Individual General Vive Latino 2027',
      'Pre-carga Digicash (Boleto de evento no incluido)',
      'Abono General Plus 2 Días',
    ]) {
      expect(judgeFestival(event({ name }))).toEqual({ ok: false, reason: 'ticket-tier' });
    }
  });

  it('refuses non-music festivals', () => {
    for (const name of [
      'Santa’s Christmas Workshop Experience',
      'Jurassic Quest – Raleigh',
      'Glow Holiday Festival 2026',
      'Festival Internacional de Cine en Guadalajara',
      'Scottish National Whisky Festival',
    ]) {
      expect(judgeFestival(event({ name }))).toEqual({ ok: false, reason: 'non-music' });
    }
  });

  it('refuses a club night that only has one or two acts', () => {
    expect(judgeFestival(event({ name: 'Earlybirds Club (21 and Over)' }))).toEqual({ ok: false, reason: 'not-a-festival' });
    expect(judgeFestival(event({ name: 'Day Fever' }))).toEqual({ ok: false, reason: 'not-a-festival' });
  });

  it('accepts a festival that never says "fest" when it bills a full card', () => {
    expect(judgeFestival(event({ name: 'Spilt Milk Canberra | 2026', _embedded: FULL_CARD }))).toEqual({ ok: true });
  });

  it('keeps real festivals whose name happens to contain "party" or "gala"', () => {
    // Kilby Block Party has no "fest" in its name, so it leans on its card.
    expect(judgeFestival(event({ name: 'Kilby Block Party 2027', _embedded: FULL_CARD }))).toEqual({ ok: true });
    expect(judgeFestival(event({ name: 'Gala Festival 2027' }))).toEqual({ ok: true });
  });

  it('falls back to a music word when Ticketmaster sends no classification', () => {
    expect(judgeFestival(event({ name: 'Rock am Ring 2027', classifications: null, _embedded: FULL_CARD })))
      .toEqual({ ok: true });

    const silent = event({ name: 'Kling Klang Treffen', classifications: [], _embedded: FULL_CARD });
    expect(judgeFestival(silent)).toEqual({ ok: false, reason: 'no-music-evidence' });
  });
});

describe('normalizeFestivalName', () => {
  it('collapses the several ways one festival is sold', () => {
    expect(normalizeFestivalName('Rio Carnaval 2027 - Palcos (Grupo Especial)')).toBe('Rio Carnaval 2027');
    expect(normalizeFestivalName('Heroes Festival Geiselwind 2027 - Opening Day')).toBe('Heroes Festival Geiselwind 2027');
    expect(normalizeFestivalName('Heroes Festival Geiselwind 2027 - Weekend')).toBe('Heroes Festival Geiselwind 2027');
    expect(normalizeFestivalName('Heroes Festival 2027 - Session 1')).toBe('Heroes Festival 2027');
    expect(normalizeFestivalName('MO Fest All Access Pass')).toBe('MO Fest');
  });

  it('leaves an ordinary name alone', () => {
    expect(normalizeFestivalName('Lollapalooza Berlin 2027')).toBe('Lollapalooza Berlin 2027');
  });
});

describe('isNonMusicFestivalName', () => {
  it('clears out what an earlier import left in the table', () => {
    expect(isNonMusicFestivalName('Psychic Medium John Edward')).toBe(true);
    expect(isNonMusicFestivalName('Bob Dylan - Official Vip Ticket Experiences')).toBe(true);
    expect(isNonMusicFestivalName('Glow Holiday Festival 2026')).toBe(true);
  });

  it('spares a real festival', () => {
    expect(isNonMusicFestivalName('Lollapalooza Berlin 2027')).toBe(false);
    expect(isNonMusicFestivalName('Kilby Block Party 2027')).toBe(false);
  });
});

describe('toFestivalCandidate', () => {
  it('maps an event onto the columns the table holds', () => {
    const candidate = toFestivalCandidate(
      event({
        name: 'Heroes Festival Geiselwind 2027 - Opening Day',
        info: 'Three days of rock.',
        images: [{ url: 'https://img/one.jpg' }, { url: 'https://img/two.jpg' }],
        _embedded: {
          attractions: [{ name: 'Act One' }, { name: 'Act Two' }],
          venues: [{ name: 'Eventzentrum Strohofer' }],
          videos: [{ id: 'abc123' }],
        },
      }),
      'de',
    );

    expect(candidate).toEqual({
      name: 'Heroes Festival Geiselwind 2027',
      region: 'europa',
      country: 'de',
      date_start: '2027-06-01',
      date_end: null,
      location: 'Eventzentrum Strohofer',
      tickets_url: 'https://example.com/tickets',
      description: 'Three days of rock.',
      lineup: ['Act One', 'Act Two'],
      image_url: ['https://img/one.jpg', 'https://img/two.jpg'],
      video_id: 'abc123',
    });
  });

  it('returns null for an event the gate refuses', () => {
    expect(toFestivalCandidate(event({ name: 'Jurassic Quest – Raleigh' }), 'us')).toBeNull();
  });
});
