import { loadEnvConfig } from '@next/env';
import { createClient } from '@supabase/supabase-js';
import {
  REFRESH_COUNTRIES,
  isNonMusicFestivalName,
  normalizeFestivalName,
  judgeFestival,
  toFestivalCandidate,
  type FestivalCandidate,
  type TicketmasterFestivalEvent,
} from '@/lib/festival-relevance';
import { SITE_REGIONS } from '@/lib/site-structure';

/**
 * Refresh the festival guide from Ticketmaster, in the shape the site can render.
 *
 *   npm run festivals:refresh -- --dry-run        # report only, writes nothing
 *   npm run festivals:refresh                     # apply
 *   npm run festivals:refresh -- --countries=gb,de
 *
 * Three things this does that `app/api/sync-festivals` never did:
 *
 *   1. **Folds countries into the six site regions.** The route stored
 *      `region = countryCode`, so `/festivals/gb` and `/festivals/it` existed while
 *      the six links the site publishes stayed empty.
 *   2. **Gates for music.** Ticketmaster's `festival` classification returns
 *      Christmas markets and dinosaur exhibitions; `lib/festival-relevance` refuses
 *      them before they reach the table.
 *   3. **Prunes.** The table held 335 festivals whose date had already passed.
 *
 * Unlike the route it also updates a row it already has, instead of only inserting
 * names it has never seen — the dates and ticket links of a returning festival are
 * exactly what goes stale.
 */

loadEnvConfig(process.cwd());

const PAGE_SIZE = 200;
/** Per-country ceiling. GB alone has 852 upcoming "festivals"; 3 pages is plenty. */
const MAX_PAGES = 3;
/** Ticketmaster's default quota is 5 requests a second. */
const REQUEST_GAP_MS = 250;
const WRITE_CHUNK = 50;

const START_DATE = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

type ExistingFestival = {
  id: string;
  name: string;
  region: string | null;
  date_start: string | null;
};

type RefusalTally = Record<string, number>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCountries(): string[] {
  const flag = process.argv.find((argument) => argument.startsWith('--countries='));
  if (!flag) return [...REFRESH_COUNTRIES];

  return flag
    .slice('--countries='.length)
    .split(',')
    .map((code) => code.trim().toLowerCase())
    .filter(Boolean);
}

async function fetchCountry(apiKey: string, country: string): Promise<TicketmasterFestivalEvent[]> {
  const events: TicketmasterFestivalEvent[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = 'https://app.ticketmaster.com/discovery/v2/events.json'
      + `?apikey=${apiKey}`
      + '&classificationName=festival'
      + `&countryCode=${country.toUpperCase()}`
      + `&startDateTime=${encodeURIComponent(START_DATE)}`
      + `&size=${PAGE_SIZE}&page=${page}&sort=date,asc`;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        console.warn(`  ${country.toUpperCase()}: HTTP ${response.status}, skipping.`);
        break;
      }

      const body = (await response.json()) as {
        _embedded?: { events?: TicketmasterFestivalEvent[] };
        page?: { totalPages?: number };
      };

      const batch = body._embedded?.events ?? [];
      events.push(...batch);

      if (batch.length < PAGE_SIZE || page + 1 >= (body.page?.totalPages ?? 1)) break;
    } catch (error: unknown) {
      console.warn(`  ${country.toUpperCase()}: ${(error as Error).message}, skipping.`);
      break;
    }

    await sleep(REQUEST_GAP_MS);
  }

  return events;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const countries = parseCountries();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const apiKey = process.env.TICKETMASTER_API_KEY;

  if (!url || !key) throw new Error('Supabase env is missing (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  if (!apiKey) throw new Error('TICKETMASTER_API_KEY is missing.');

  const supabase = createClient(url, key, { auth: { persistSession: false } });

  /**
   * `date_end` arrives with `20261209160000_add_festivals_date_end_updated_at.sql`,
   * which may not have run yet. Probe once and write the column only when it
   * exists: sending it blind makes every update fail on an unknown column, and the
   * refresh would report zero work done.
   */
  const { error: dateEndProbeError } = await supabase.from('festivals').select('date_end').limit(1);
  const hasDateEnd = !dateEndProbeError;
  if (!hasDateEnd) {
    console.warn('festivals.date_end does not exist yet; end dates will be skipped. Run `npm run db:migrate` to store them.');
  }

  console.log(`Festival refresh — ${countries.length} countries, ${dryRun ? 'DRY RUN' : 'APPLY'}, start ${START_DATE}`);

  // What the table already holds, so a known festival is updated rather than
  // inserted twice and a past one can be pruned.
  const existing: ExistingFestival[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('festivals')
      .select('id, name, region, date_start')
      .order('id', { ascending: true })
      .range(from, from + 999);

    if (error) throw new Error(`Could not read the festivals table: ${error.message}`);

    const batch = (data || []) as ExistingFestival[];
    existing.push(...batch);
    if (batch.length < 1000) break;
  }

  console.log(`Table holds ${existing.length} rows; ${existing.filter((row) => row.date_start && row.date_start < today()).length} of them are in the past.`);

  /**
   * Grouped by the *normalised* name, because that is what the candidate side uses.
   *
   * Keyed on the raw name, a stored "MO Fest All Access" would never match the
   * candidate "MO Fest": every run would insert the festival again while the
   * variant it superseded stayed in the table. Renaming the variant is not enough
   * either — `festivals.name` is unique, so an update to a name another row already
   * holds is rejected. The group's canonical row is kept and the variants are
   * deleted.
   */
  const groups = new Map<string, ExistingFestival[]>();
  for (const row of existing) {
    const key = normalizeFestivalName(row.name).toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const byName = new Map<string, ExistingFestival>();
  const duplicateRows: ExistingFestival[] = [];

  for (const [key, group] of groups) {
    const canonical = group.find((row) => row.name.toLowerCase() === key) ?? group[0];
    byName.set(key, canonical);
    for (const row of group) {
      if (row !== canonical) duplicateRows.push(row);
    }
  }

  const refusals: RefusalTally = {};
  const candidates = new Map<string, FestivalCandidate>();
  let fetched = 0;

  for (const [index, country] of countries.entries()) {
    const events = await fetchCountry(apiKey, country);
    fetched += events.length;

    let kept = 0;
    for (const event of events) {
      // Judge first so the report can say *why* an event was refused, not just that
      // it was.
      const verdict = judgeFestival(event);
      if (!verdict.ok) {
        refusals[verdict.reason] = (refusals[verdict.reason] ?? 0) + 1;
        continue;
      }

      const candidate = toFestivalCandidate(event, country);
      if (!candidate) {
        refusals.unmapped = (refusals.unmapped ?? 0) + 1;
        continue;
      }

      kept += 1;
      const nameKey = candidate.name.toLowerCase();
      const current = candidates.get(nameKey);
      // One row per name: the unique index is on `name`, and the earliest upcoming
      // date is the one a reader is looking for.
      if (!current || candidate.date_start < current.date_start) candidates.set(nameKey, candidate);
    }

    console.log(`  ${String(index + 1).padStart(2)}/${countries.length} ${country.toUpperCase()}: ${events.length} events, ${kept} passed the gate`);
    await sleep(REQUEST_GAP_MS);
  }

  const upcoming = Array.from(candidates.values());
  const toInsert = upcoming.filter((candidate) => !byName.has(candidate.name.toLowerCase()));
  const toUpdate = upcoming.filter((candidate) => byName.has(candidate.name.toLowerCase()));
  /**
   * Rows whose date has passed, plus rows an earlier import let in that the
   * name-only gate now refuses. A stored row cannot be re-judged from a live event
   * — the event is gone — but non-music vocabulary and ticket tiers are visible in
   * the name alone.
   */
  const pastRows = existing.filter((row) => Boolean(row.date_start) && (row.date_start as string) < today());
  const junkRows = existing.filter((row) => !pastRows.includes(row) && isNonMusicFestivalName(row.name));
  const supersededRows = duplicateRows.filter((row) => !pastRows.includes(row) && !junkRows.includes(row));
  const toPrune = [...pastRows, ...junkRows, ...supersededRows];

  const perRegion = SITE_REGIONS.map((region) => ({
    region,
    count: upcoming.filter((candidate) => candidate.region === region).length,
  })).filter((entry) => entry.count > 0);

  console.log('');
  console.log(`Fetched ${fetched} events → ${upcoming.length} unique music festivals.`);
  console.log(`  insert ${toInsert.length} | update ${toUpdate.length} | prune ${toPrune.length} (${pastRows.length} past, ${junkRows.length} non-music, ${supersededRows.length} superseded variants)`);
  for (const row of junkRows) {
    console.log(`    would remove: ${row.name.slice(0, 70)}`);
  }
  console.log(`  per region: ${perRegion.map((entry) => `${entry.region}=${entry.count}`).join(' ') || 'none'}`);
  console.log(`  refused: ${Object.entries(refusals).map(([reason, count]) => `${reason}=${count}`).join(' ') || 'none'}`);

  for (const { region } of perRegion) {
    const sample = upcoming.filter((candidate) => candidate.region === region).slice(0, 6);
    console.log(`\n[${region}]`);
    for (const candidate of sample) {
      console.log(`  ${candidate.date_start}  ${candidate.name.slice(0, 58).padEnd(58)}  ${candidate.location.slice(0, 28)}`);
    }
  }

  if (dryRun) {
    console.log('\nDRY RUN — nothing written.');
    return;
  }

  // 1. Prune past festivals.
  let pruned = 0;
  for (let index = 0; index < toPrune.length; index += WRITE_CHUNK) {
    const ids = toPrune.slice(index, index + WRITE_CHUNK).map((row) => row.id);
    const { error } = await supabase.from('festivals').delete().in('id', ids);
    if (error) throw new Error(`Prune failed: ${error.message}`);
    pruned += ids.length;
  }

  // 2. Update known festivals — the dates and links are the point of the refresh.
  let updated = 0;
  for (const candidate of toUpdate) {
    const row = byName.get(candidate.name.toLowerCase());
    if (!row) continue;

    const { error } = await supabase
      .from('festivals')
      .update({
        name: candidate.name,
        region: candidate.region,
        date_start: candidate.date_start,
        ...(hasDateEnd ? { date_end: candidate.date_end } : {}),
        location: candidate.location,
        tickets_url: candidate.tickets_url,
        ...(candidate.description ? { description: candidate.description } : {}),
        ...(candidate.lineup.length > 0 ? { lineup: candidate.lineup } : {}),
        ...(candidate.image_url.length > 0 ? { image_url: candidate.image_url } : {}),
        ...(candidate.video_id ? { video_id: candidate.video_id } : {}),
      })
      .eq('id', row.id);

    if (error) {
      console.warn(`  update failed for "${candidate.name}": ${error.message}`);
      continue;
    }

    updated += 1;
  }

  // 3. Insert the new ones.
  let inserted = 0;
  for (let index = 0; index < toInsert.length; index += WRITE_CHUNK) {
    const chunk = toInsert.slice(index, index + WRITE_CHUNK).map((candidate) => ({
      name: candidate.name,
      region: candidate.region,
      date_start: candidate.date_start,
      ...(hasDateEnd ? { date_end: candidate.date_end } : {}),
      location: candidate.location,
      tickets_url: candidate.tickets_url,
      description: candidate.description,
      lineup: candidate.lineup,
      image_url: candidate.image_url,
      video_id: candidate.video_id,
    }));

    /*
     * Upsert on `name` rather than insert. The plan decides insert-vs-update from a
     * read that can be stale by the time the write lands (a name the read missed,
     * or one a previous prune freed), and an insert then fails on the unique index
     * — or worse, a second pass adds a row the first pass would have updated.
     */
    const { error } = await supabase.from('festivals').upsert(chunk, { onConflict: 'name' });
    if (error) {
      console.warn(`  upsert chunk failed: ${error.message}`);
      continue;
    }

    inserted += chunk.length;
  }

  /*
   * Final sweep: a row added between the read and the write, or normalised to the
   * same name as another, would otherwise sit beside its own duplicate. Re-read and
   * delete the non-canonical member of each pair.
   */
  const { data: after } = await supabase.from('festivals').select('id, name, region, date_start');
  const finalGroups = new Map<string, ExistingFestival[]>();
  for (const row of (after || []) as ExistingFestival[]) {
    const key = normalizeFestivalName(row.name).toLowerCase();
    finalGroups.set(key, [...(finalGroups.get(key) ?? []), row]);
  }

  let deduped = 0;
  for (const [key, group] of finalGroups) {
    if (group.length < 2) continue;
    const canonical = group.find((row) => row.name.toLowerCase() === key) ?? group[0];
    const extraIds = group.filter((row) => row !== canonical).map((row) => row.id);
    const { error } = await supabase.from('festivals').delete().in('id', extraIds);
    if (error) {
      console.warn(`  dedupe failed for "${key}": ${error.message}`);
      continue;
    }
    deduped += extraIds.length;
  }

  console.log(`\nApplied: inserted ${inserted}, updated ${updated}, pruned ${pruned}, deduped ${deduped}.`);
  console.log(hasDateEnd
    ? 'End dates stored in festivals.date_end.'
    : 'End dates not stored: run `npm run db:migrate` to add festivals.date_end.');
}

main().catch((error: unknown) => {
  console.error('Festival refresh failed:', error);
  process.exit(1);
});
