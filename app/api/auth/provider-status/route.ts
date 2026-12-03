import { NextResponse, type NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Whether a social provider can actually complete a sign-in.
 *
 * Spotify and TikTok are enabled from outside this repository, so a
 * misconfiguration is invisible until someone clicks. The visitor is then
 * stranded on the provider's own error screen, with no route back to the site —
 * which is what a provider holding the wrong app credentials answers with
 * (`Invalid platform app` was that screen).
 *
 * Google and Facebook are verified and are never probed. They keep their single
 * click without an extra round trip.
 *
 * The check asks Supabase for its authorize redirect and reads the status
 * instead of following it: a provider that is not enabled answers 400, and one
 * that is answers 302. Nothing provider-specific is inspected, so enabling
 * Spotify in the dashboard is all it takes for the button to start working —
 * there is no flag to remember.
 */
const KNOWN_PROVIDERS = ['spotify', 'custom:tiktok'];
const CALLBACK_PATH = '/auth/callback';

type AuthorizeProbe =
  | { ok: true; location: URL }
  | { ok: false; reason: string };

async function probeAuthorize(
  provider: string,
  { supabaseUrl, supabaseKey, origin }: { supabaseUrl: string; supabaseKey: string; origin: string },
): Promise<AuthorizeProbe> {
  const authorizeUrl = new URL(`${supabaseUrl}/auth/v1/authorize`);
  authorizeUrl.searchParams.set('provider', provider);
  authorizeUrl.searchParams.set('redirect_to', `${origin}${CALLBACK_PATH}`);

  const response = await fetch(authorizeUrl, {
    // Read the redirect instead of following it: following hands back the
    // provider's HTML page instead of a status we can judge.
    redirect: 'manual',
    headers: { apikey: supabaseKey, Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
  });

  if (response.status < 300 || response.status >= 400) {
    return {
      ok: false,
      reason: `Provider is not enabled (Supabase answered ${response.status}).`,
    };
  }

  const location = response.headers.get('location');
  if (!location) return { ok: false, reason: 'Supabase did not redirect to the provider.' };

  try {
    return { ok: true, location: new URL(location) };
  } catch {
    return { ok: false, reason: 'Supabase redirected to an unreadable URL.' };
  }
}

export async function GET(request: NextRequest) {
  const provider = request.nextUrl.searchParams.get('provider')?.trim() || '';

  if (!KNOWN_PROVIDERS.includes(provider)) {
    return NextResponse.json(
      { available: false, reason: 'Unknown provider.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json(
      { available: false, reason: 'Supabase is not configured on the server.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const probe = await probeAuthorize(provider, {
      supabaseUrl,
      supabaseKey,
      origin: request.nextUrl.origin,
    });

    return NextResponse.json(
      { available: probe.ok, reason: probe.ok ? null : probe.reason },
      { headers: { 'Cache-Control': 'private, max-age=300' } },
    );
  } catch (error: unknown) {
    console.error('PROVIDER_STATUS_ERROR:', error);
    return NextResponse.json(
      { available: false, reason: 'The provider could not be checked.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
