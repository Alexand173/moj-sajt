import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import TourProfilePage from '@/components/TourProfilePage';
import StructuredData from '@/components/StructuredData';
import { artistProfilePath, getArtistProfileData, looksLikeEventListing } from '@/lib/tour-profile';

/**
 * `/artist/<slug>` — one profile per artist.
 *
 * The route it replaces was `/tickets/<region>/artist/<slug>`, which made the same
 * artist a different page per region and deleted the page from search the moment the
 * tour left that region. The region belongs to a date, not to the artist, so the
 * profile collects every city the artist is playing and the legacy paths 301 here.
 */

export const revalidate = 300;

interface ArtistPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Indexable when the profile is approved, seeded, or the artist still has dates on
 * sale. A profile that is only a fallback shell around a finished tour keeps
 * answering readers but stops advertising itself.
 */
function shouldIndex(data: NonNullable<Awaited<ReturnType<typeof getArtistProfileData>>>): boolean {
  // A scraped ticket page that was filed as an artist ("… Venue Premium Tickets")
  // gets a URL like any other row, but it is not a profile worth indexing.
  if (looksLikeEventListing(data.profile.canonicalName)) return false;

  return data.profile.aiStatus === 'reviewed'
    || data.profile.contentOrigin === 'seeded'
    || data.hasLiveDates;
}

export async function generateMetadata({ params }: ArtistPageProps): Promise<Metadata> {
  const { slug } = await params;
  const data = await getArtistProfileData(slug);
  if (!data) return { title: 'Artist profile not found | MusicTop', robots: { index: false, follow: true } };

  const canonical = `https://musictop.net${artistProfilePath(data.canonicalSlug)}`;
  const indexable = shouldIndex(data);

  return {
    title: data.profile.seoTitle,
    description: data.profile.seoDescription,
    authors: [{ name: 'MusicTop Editorial' }],
    creator: 'MusicTop Editorial',
    publisher: 'MusicTop',
    alternates: { canonical },
    openGraph: {
      title: data.profile.seoTitle,
      description: data.profile.seoDescription,
      url: canonical,
      siteName: 'MusicTop',
      type: 'website',
      images: [{ url: data.profile.heroImageUrl, alt: `${data.profile.canonicalName} tour profile` }],
    },
    twitter: {
      card: 'summary_large_image',
      title: data.profile.seoTitle,
      description: data.profile.seoDescription,
      images: [data.profile.heroImageUrl],
    },
    robots: indexable ? undefined : { index: false, follow: true },
  };
}

export default async function ArtistProfileRoute({ params }: ArtistPageProps) {
  const { slug } = await params;
  const data = await getArtistProfileData(slug);
  if (!data) notFound();

  // A legacy or alias slug is not canonical: move the reader to the one URL.
  if (slug !== data.canonicalSlug) {
    permanentRedirect(artistProfilePath(data.canonicalSlug));
  }

  return (
    <>
      <StructuredData
        data={{
          '@context': 'https://schema.org',
          '@type': 'ProfilePage',
          name: data.profile.seoTitle,
          description: data.profile.seoDescription,
          url: `https://musictop.net${data.pageUrl}`,
          mainEntity: {
            '@type': 'MusicGroup',
            name: data.profile.canonicalName,
            description: data.profile.bio,
            image: [data.profile.heroImageUrl, ...data.profile.galleryImageUrls].filter(Boolean),
          },
          isPartOf: { '@type': 'WebSite', name: 'MusicTop', url: 'https://musictop.net' },
        }}
      />
      <TourProfilePage data={data} />
    </>
  );
}
