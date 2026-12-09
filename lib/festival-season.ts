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
