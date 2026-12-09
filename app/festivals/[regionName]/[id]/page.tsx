import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { CalendarDays, MapPin } from 'lucide-react';
import StructuredData from '@/components/StructuredData';
import { festivalDateRange, festivalYear } from '@/lib/festival-season';
import { createBreadcrumbListSchema, createMusicEventSchema, createVideoObjectSchema } from '@/lib/seo-schema';
import { getPublicSupabaseClient } from '@/lib/supabase-public';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ regionName: string; id: string }>;
}): Promise<Metadata> {
  const { regionName, id } = await params;
  const region = regionName.toLowerCase();
  const canonical = `/festivals/${encodeURIComponent(region)}/${encodeURIComponent(id)}`;

  return {
    title: `Festival Details in ${region.toUpperCase()}`,
    description: `Explore festival details, lineup information, and official tickets for this ${region.toUpperCase()} music festival.`,
    alternates: { canonical },
    openGraph: {
      title: `Festival Details in ${region.toUpperCase()}`,
      description: `Explore festival details, lineup information, and official tickets for this ${region.toUpperCase()} music festival.`,
      url: canonical,
      type: 'website',
    },
  };
}

/**
 * `date_end` arrived with `20261209160000_add_festivals_date_end_updated_at`. Before
 * that the page passed `fest.date_end` into the event schema anyway, so `endDate` was
 * silently `undefined` on every festival; now the column is real and the schema says so.
 */
type FestivalRecord = {
  name: string;
  location: string;
  description: string | null;
  lineup: string[] | null;
  image_url: string[] | null;
  date_start: string | null;
  date_end: string | null;
  video_id: string | null;
  tickets_url: string;
  /** The region the row belongs to, which the URL must agree with. */
  region: string | null;
};

export default async function FestivalDetailPage({
  params,
}: {
  params: Promise<{ regionName: string; id: string }>;
}) {
  const { id, regionName } = await params;
  const supabase = getPublicSupabaseClient();
  if (!supabase) notFound();

  let fest: FestivalRecord | null = null;
  try {
    const { data } = await supabase.from('festivals').select('*').eq('id', id).single();
    fest = data as FestivalRecord | null;
  } catch (error) {
    console.warn(`Could not load festival ${id}:`, error);
  }

  if (!fest) notFound();

  /**
   * The row is found by id alone, so any region segment resolves. Once the refresh
   * folds countries into the six site regions (`gb` → `uk`, `it` → `europa`), both
   * the old and the new URL would answer 200 and each would declare itself
   * canonical — one festival, two indexed pages. Redirect to the row's own region.
   */
  const rowRegion = fest.region?.trim().toLowerCase() || '';
  if (rowRegion && rowRegion !== regionName.toLowerCase()) {
    // Permanent: the region fold is not going to be reversed, so search engines
    // should move the URL rather than keep asking.
    permanentRedirect(`/festivals/${encodeURIComponent(rowRegion)}/${encodeURIComponent(id)}`);
  }

  const year = festivalYear(fest.date_start);
  const dates = festivalDateRange(fest.date_start, fest.date_end);
  const pageUrl = `/festivals/${encodeURIComponent(rowRegion || regionName)}/${encodeURIComponent(id)}`;
  const breadcrumbSchema = createBreadcrumbListSchema([
    { name: 'Home', url: '/' },
    { name: `${regionName.toUpperCase()} Festivals`, url: `/festivals/${encodeURIComponent(regionName)}` },
    { name: fest.name, url: pageUrl },
  ]);
  const festivalEventSchema = fest.date_start
    ? createMusicEventSchema({
        name: fest.name,
        description: fest.description,
        startDate: fest.date_start,
        // The real end of the run, now that the column exists.
        endDate: dates.endDate,
        location: fest.location,
        url: pageUrl,
        image: fest.image_url || undefined,
        lineup: fest.lineup,
        ticketsUrl: fest.tickets_url,
      })
    : null;
  const festivalVideoSchema = fest.video_id
    ? createVideoObjectSchema({
        name: `${fest.name} festival video`,
        description: fest.description,
        videoId: fest.video_id,
        pageUrl,
      })
    : null;

  return (
    <div className="mt-page mt-page--paper pt-10 pb-20 font-sans">
      <StructuredData data={breadcrumbSchema} />
      {festivalEventSchema && <StructuredData data={festivalEventSchema} />}
      {festivalVideoSchema && <StructuredData data={festivalVideoSchema} />}
      <div className="mt-container">
        <Link href={`/festivals/${regionName}`} className="mb-12 inline-flex items-center gap-2 border-b border-ink pb-2 text-[10px] font-black tracking-[0.25em] text-ink uppercase transition-colors hover:border-accent-red hover:text-accent-red">
          ← Back to {regionName.toUpperCase()} calendar
        </Link>

        <header className="relative mb-14 border-b border-line pb-10">
          <p className="mt-kicker">Festival profile</p>
          <h1 className="mt-5 max-w-5xl text-[clamp(3.5rem,9vw,8rem)] font-black leading-[0.82] tracking-[-0.08em] text-ink uppercase">{fest.name}</h1>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <div className="inline-flex max-w-full items-center gap-2 bg-ink px-4 py-2 text-xs font-black tracking-[0.12em] text-white uppercase"><MapPin aria-hidden="true" className="size-3 text-accent-blue" /><span className="truncate">{fest.location} · {year}</span></div>
            {dates.label && (
              <div className="inline-flex items-center gap-2 border border-line bg-white px-4 py-2 text-xs font-black tracking-[0.12em] text-ink uppercase"><CalendarDays aria-hidden="true" className="size-3 text-accent-red" /><span>{dates.label}</span></div>
            )}
          </div>
        </header>

        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-16">
          <main className="lg:col-span-8">
            {fest.video_id && (
              <div className="mb-14 aspect-video overflow-hidden border border-ink bg-ink shadow-[12px_12px_0_var(--mt-accent-red)]">
                <iframe
                  src={`https://www.youtube.com/embed/${fest.video_id}?rel=0&modestbranding=1`}
                  title={`${fest.name} festival video`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                  referrerPolicy="strict-origin-when-cross-origin"
                  loading="lazy"
                  allowFullScreen
                  className="h-full w-full transition-all duration-700"
                />
              </div>
            )}

            <section className="mb-16">
              <div className="mb-5 flex items-center gap-2 text-[10px] font-black tracking-[0.24em] text-accent-red uppercase"><CalendarDays aria-hidden="true" className="size-3" /> About the festival</div>
              <p className="border-l-4 border-accent-red pl-6 text-2xl font-black leading-[0.95] tracking-[-0.04em] text-muted sm:text-4xl">&quot;{fest.description || 'Festival details will be updated soon.'}&quot;</p>
            </section>

            <section className="mb-20">
              <h2 className="mb-8 flex items-center gap-3 text-xs font-black tracking-[0.3em] text-ink uppercase"><span className="h-px w-8 bg-accent-red" />Official {year} lineup</h2>
              {fest.lineup && fest.lineup.length > 0 ? (
                <div className="flex flex-wrap gap-x-8 gap-y-4 border-b border-line pb-12">
                  {fest.lineup.map((artist, index) => <span key={`${artist}-${index}`} className="text-3xl font-black leading-none tracking-[-0.06em] text-ink transition-colors hover:text-accent-red sm:text-5xl">{artist}</span>)}
                </div>
              ) : <p className="border border-line bg-paper-muted p-8 text-sm font-bold text-muted">Lineup information will be announced soon.</p>}
            </section>

            {Array.isArray(fest.image_url) && fest.image_url.length > 0 && (
              <section>
                <h2 className="mb-8 text-xs font-black tracking-[0.3em] text-ink uppercase">Festival gallery</h2>
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                  {fest.image_url.map((image, index) => <div key={`${image}-${index}`} className="group aspect-[16/10] overflow-hidden bg-ink"><img src={image} alt={`${fest.name} festival image ${index + 1}`} loading="lazy" decoding="async" className="h-full w-full object-cover transition-all duration-700 group-hover:scale-105" /></div>)}
                </div>
              </section>
            )}
          </main>

          <aside className="border-t border-line pt-6 lg:col-span-4 lg:border-l lg:border-t-0 lg:pl-8">
            <p className="mt-meta text-muted">Official festival source</p>
            <h2 className="mt-3 text-2xl font-black leading-none tracking-[-0.04em] text-ink uppercase">Plan the experience</h2>
            <p className="mt-4 text-sm leading-relaxed text-muted">Check the official festival page for the latest schedule, lineup updates, and ticket information.</p>
            <a href={fest.tickets_url} target="_blank" rel="noopener noreferrer" className="mt-7 inline-flex items-center gap-2 bg-ink px-5 py-3 text-[10px] font-black tracking-[0.18em] text-white uppercase transition-colors hover:bg-accent-red">Visit official site <span aria-hidden="true">↗</span></a>
          </aside>
        </div>
      </div>
    </div>
  );
}
