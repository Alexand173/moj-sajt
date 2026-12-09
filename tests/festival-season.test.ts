import { describe, expect, it } from 'vitest';
import { festivalDateRange } from '@/lib/festival-season';

/**
 * How a festival's dates read on the page.
 *
 * `festivals` has held a start date and an end date since
 * `20261209160000_add_festivals_date_end_updated_at`, but most rows are single-day —
 * so printing both ends of a one-day festival is noise, while the schema still wants
 * the real `endDate`. Hence two outputs from one input: a label for the page and a
 * machine value for the JSON-LD.
 */
describe('festivalDateRange', () => {
  it('reads a single day as one date', () => {
    expect(festivalDateRange('2027-07-10', null).label).toBe('10 Jul 2027');
  });

  it('collapses a one-day festival that stores an identical end date', () => {
    expect(festivalDateRange('2027-07-10', '2027-07-10').label).toBe('10 Jul 2027');
  });

  it('shows a range across days in the same year', () => {
    expect(festivalDateRange('2027-07-10', '2027-07-12').label).toBe('10 Jul – 12 Jul 2027');
  });

  it('repeats the year when the festival runs over new year', () => {
    expect(festivalDateRange('2026-12-30', '2027-01-02').label).toBe('30 Dec 2026 – 2 Jan 2027');
  });

  it('keeps the real end date for the schema, even when the label hides it', () => {
    expect(festivalDateRange('2027-07-10', '2027-07-10')).toEqual({
      label: '10 Jul 2027',
      endDate: '2027-07-10',
    });
  });

  it('reports nothing when there is no start date', () => {
    expect(festivalDateRange(null, '2027-07-12')).toEqual({ label: null, endDate: null });
  });

  it('ignores an unparseable end date instead of printing Invalid Date', () => {
    expect(festivalDateRange('2027-07-10', 'not-a-date')).toEqual({ label: '10 Jul 2027', endDate: null });
  });

  it('reads the stored date in UTC, not local time', () => {
    // `2027-07-10` parses as UTC midnight; a local-time formatter west of UTC would
    // print 9 Jul for every festival.
    expect(festivalDateRange('2027-07-10', null).label).toBe('10 Jul 2027');
  });
});
