import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { toFestivalCandidate, type TicketmasterFestivalEvent } from '@/lib/festival-relevance';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

/**
 * Import one country's upcoming festivals from Ticketmaster.
 *
 * The filtering and the region mapping live in `lib/festival-relevance`, shared
 * with `scripts/refresh-festivals.ts`. Both defects this route used to have are
 * fixed there: it stored `region = countryCode`, which created `/festivals/gb` and
 * `/festivals/it` pages no site link points at, and its keyword list let in a
 * psychic medium show and VIP ticket bundles.
 *
 * Query param keeps the name `region` for the existing callers, but the value is a
 * **country code**: `?region=gb`.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const country = (searchParams.get('region') || 'us').toLowerCase();
    const startDateTime = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

    const tmUrl = 'https://app.ticketmaster.com/discovery/v2/events.json'
      + `?apikey=${process.env.TICKETMASTER_API_KEY}`
      + '&classificationName=festival'
      + `&countryCode=${country.toUpperCase()}`
      + `&startDateTime=${encodeURIComponent(startDateTime)}`
      + '&size=50&sort=date,asc';

    const response = await fetch(tmUrl);
    const data = (await response.json()) as {
      _embedded?: { events?: TicketmasterFestivalEvent[] };
      fault?: { faultstring?: string };
    };

    if (!response.ok) {
      return NextResponse.json({ error: data.fault?.faultstring || 'Ticketmaster refused the request.' }, { status: 502 });
    }

    const events = data._embedded?.events ?? [];
    if (events.length === 0) return NextResponse.json({ message: 'Nema festivala' });

    const candidates = new Map<string, NonNullable<ReturnType<typeof toFestivalCandidate>>>();

    for (const event of events) {
      const candidate = toFestivalCandidate(event, country);
      if (!candidate) continue;

      // One row per name: the table's unique index is on `name`.
      const key = candidate.name.toLowerCase();
      const current = candidates.get(key);
      if (!current || candidate.date_start < current.date_start) candidates.set(key, candidate);
    }

    const cleanData = Array.from(candidates.values());
    if (cleanData.length === 0) {
      return NextResponse.json({ message: 'Nema validnih muzičkih festivala nakon filtriranja.' });
    }

    // `date_end` is collected but the column does not exist, so it is not sent.
    const { error } = await supabase
      .from('festivals')
      .upsert(
        cleanData.map((candidate) => ({
          name: candidate.name,
          region: candidate.region,
          date_start: candidate.date_start,
          location: candidate.location,
          tickets_url: candidate.tickets_url,
          description: candidate.description,
          lineup: candidate.lineup,
          image_url: candidate.image_url,
          video_id: candidate.video_id,
        })),
        { onConflict: 'name' },
      );

    if (error) throw error;

    return NextResponse.json({ status: 'Success', country, region: cleanData[0]?.region ?? null, saved: cleanData.length });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const dynamic = 'force-dynamic';
