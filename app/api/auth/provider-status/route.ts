import { NextResponse, type NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Whether a social provider is actually wired up.
 *
 * Instagram and TikTok are Supabase custom providers, so a misconfiguration is
 * invisible until someone clicks: Instagram redirected straight to Meta's
 * `Invalid platform app` screen (the stored client id belonged to the Facebook
 * app, not an Instagram app), and TikTok returned a 400 because the provider
 * does not exist in the project at all. Both strands the visitor mid-flow with
 * nothing to recover from, on a page they cannot get back from.
 *
 * The check asks Supabase's own authorize endpoint and reads the answer:
 * a 3xx means the provider exists and is enabled, a 4xx means it does not.
 * Google and Facebook skip this — they are known good and stay one click.
 */
const KNOWN_PROVIDERS = ['google', 'facebook', 'custom:instagram', 'custom:tiktok'];
const CALLBACK_PATH = '/auth/callback';

/**
 * Providers whose Supabase entry can exist while the provider itself still
 * refuses the visitor.
 *
 * Instagram is exactly that today: Supabase answers 302 and the browser leaves
 * for Meta, which then shows `Invalid Request: Invalid platform app` because the
 * stored client id belongs to the Facebook app rather than an Instagram app.
 * The failure is three redirects deep — too deep to probe on every click — so
 * it is declared here and flipped from Vercel once a real Instagram app is
 * approved and the provider is verified end to end.
 */
const READINESS_ENV: Record<string, string> = {
  'custom:instagram': 'INSTAGRAM_AUTH_READY',
};

export async function GET(request: NextRequest) {
  const provider = request.nextUrl.searchParams.get('provider')?.trim() || '';

  if (!KNOWN_PROVIDERS.includes(provider)) {
    return NextResponse.json(
      { available: false, reason: 'Unknown provider.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const readinessVariable = READINESS_ENV[provider];
  if (readinessVariable && process.env[readinessVariable]?.trim().toLowerCase() !== 'true') {
    return NextResponse.json(
      {
        available: false,
        reason: `The provider is declared not ready; set ${readinessVariable}=true once it is verified.`,
      },
      { headers: { 'Cache-Control': 'no-store' } },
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

  const origin = request.nextUrl.origin;
  const authorizeUrl = new URL(`${supabaseUrl}/auth/v1/authorize`);
  authorizeUrl.searchParams.set('provider', provider);
  authorizeUrl.searchParams.set('redirect_to', `${origin}${CALLBACK_PATH}`);

  try {
    const response = await fetch(authorizeUrl, {
      // Read the redirect instead of following it: following would hand back a
      // provider HTML page (Meta's error screen, for instance) instead of a
      // status we can judge.
      redirect: 'manual',
      headers: { apikey: supabaseKey, Accept: 'application/json' },
      cache: 'no-store',
    });

    const available = response.status >= 300 && response.status < 400;

    return NextResponse.json(
      {
        available,
        reason: available ? null : `Provider is not enabled (Supabase answered ${response.status}).`,
      },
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
