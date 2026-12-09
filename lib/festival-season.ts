/**
 * The year label the festival pages carry.
 *
 * It used to be the literal string `2026` in four places — the metadata title, the
 * kicker, the "lineup" heading and the badge on each detail page — so every page
 * went stale on 1 January while still claiming to be a guide to the current season.
 *
 * A festival season is summer-weighted: from October the festivals a reader is
 * planning for are next year's. Where the page already knows real dates it prefers
 * them over any assumption.
 */

/** The season a reader is planning for right now. */
export function festivalSeasonYear(now: Date = new Date()): number {
  const year = now.getFullYear();
  return now.getMonth() >= 9 ? year + 1 : year;
}

function yearOf(value: string | null | undefined): number | null {
  if (!value) return null;

  const year = new Date(value).getFullYear();
  return Number.isNaN(year) ? null : year;
}

/**
 * `['2027-06-01', '2027-08-14']` → `2027`
 * `['2026-12-27', '2027-04-22']` → `2026–27`
 * `[]` → the computed season year
 */
export function festivalSeasonLabel(dates: Array<string | null | undefined>, now: Date = new Date()): string {
  const years = Array.from(
    new Set(dates.map(yearOf).filter((year): year is number => year !== null)),
  ).sort((a, b) => a - b);

  if (years.length === 0) return String(festivalSeasonYear(now));

  const first = years[0];
  const last = years[years.length - 1];
  if (first === last) return String(first);

  return `${first}–${String(last).slice(-2)}`;
}

/** The year a single festival belongs to, for the badge on its detail page. */
export function festivalYear(date: string | null | undefined, fallback: number = festivalSeasonYear()): number {
  return yearOf(date) ?? fallback;
}

const DAY_AND_MONTH = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  // `date` columns arrive as `2027-07-10`, which parses as UTC midnight. Reading it
  // in local time west of UTC would print the previous day.
  timeZone: 'UTC',
});

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function withYear(date: Date): string {
  return `${DAY_AND_MONTH.format(date)} ${date.getUTCFullYear()}`;
}

export type FestivalDateRange = {
  /** `10 Jul 2027`, or `10 Jul – 12 Jul 2027` for a festival that runs several days. */
  label: string | null;
  /** The real end date for schema.org `endDate`; null when the row has none. */
  endDate: string | null;
};

/**
 * How a festival's dates read.
 *
 * `festivals` stores a start and an end, and most rows are one day. Printing both
 * ends of a one-day festival ("10 Jul 2027 – 10 Jul 2027") is noise, so the range only
 * appears when the two days actually differ — while the schema keeps the real
 * `endDate`, because a search engine wants the fact, not the abbreviation.
 */
export function festivalDateRange(
  dateStart: string | null | undefined,
  dateEnd: string | null | undefined,
): FestivalDateRange {
  const start = parseDate(dateStart);
  if (!start) return { label: null, endDate: null };

  const end = parseDate(dateEnd);
  // An unparseable end date is dropped, not passed through: it would land in the
  // JSON-LD as `"endDate": "not-a-date"` and invalidate the event.
  if (!end) return { label: withYear(start), endDate: null };
  if (end.getTime() === start.getTime()) return { label: withYear(start), endDate: dateEnd || null };

  const label = start.getUTCFullYear() === end.getUTCFullYear()
    ? `${DAY_AND_MONTH.format(start)} – ${withYear(end)}`
    : `${withYear(start)} – ${withYear(end)}`;

  return { label, endDate: dateEnd || null };
}
