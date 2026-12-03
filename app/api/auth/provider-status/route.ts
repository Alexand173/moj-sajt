import { NextResponse, type NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Whether a social provider can actually complete a sign-in.
 *
 * Instagram and TikTok are Supabase custom providers, so a misconfiguration is
 * invisible until someone clicks: Instagram sent visitors straight to Meta's
 * `Invalid Request: Invalid platform app` screen, and TikTok answered 400
 * because the provider does not exist in the project at all. Both stranded the
 * visitor mid-flow on a page they could not get back from.
 *
 * Google and Facebook are never probed. They are verified, and they keep their
 * single click without an extra round trip.
 *
 * Instagram is checked against the two mistakes that strand a visitor, both
 * visible in Supabase's own redirect before Meta is involved:
 *   1. the client id equals the Facebook app's id — Instagram requires a
 *      separate "Instagram App ID" from the Instagram product;
 *   2. the scope is one of the retired values (`user_profile`, `business_basic`,
 *      deprecated by Meta on 2025-01-27) instead of `instagram_business_basic`.
 * Both are read from the authorize redirect, so the answer corrects itself the
 * moment the provider is configured properly — no flag to remember.
 */
const KNOWN_PROVIDERS = ['google', 'facebook', 'custom:instagram', 'custom:tiktok'];
const CALLBACK_PATH = '/auth/callback';
const RETIRED_INSTAGRAM_SCOPES = new Set([
  'user_profile',
  'business_basic',
  'business_content_publish',
  'business_manage_comments',
  'business_manage_messages',
]);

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

  const context = { supabaseUrl, supabaseKey, origin: request.nextUrl.origin };

  try {
    const probe = await probeAuthorize(provider, context);

    if (!probe.ok) {
      return NextResponse.json(
        { available: false, reason: probe.reason },
        { headers: { 'Cache-Control': 'private, max-age=300' } },
      );
    }

    if (provider === 'custom:instagram') {
      const clientId = probe.location.searchParams.get('client_id') || '';
      const scope = probe.location.searchParams.get('scope') || '';
      const scopes = scope.split(/[\s,]+/).filter(Boolean);
      const retiredScope = scopes.find((value) => RETIRED_INSTAGRAM_SCOPES.has(value));

      if (retiredScope) {
        return NextResponse.json(
          {
            available: false,
            reason: `Instagram still requests the retired scope "${retiredScope}"; it needs instagram_business_basic.`,
          },
          { headers: { 'Cache-Control': 'private, max-age=300' } },
        );
      }

      const facebook = await probeAuthorize('facebook', context);
      if (facebook.ok) {
        const facebookClientId = facebook.location.searchParams.get('client_id') || '';
        if (clientId && facebookClientId && clientId === facebookClientId) {
          return NextResponse.json(
            {
              available: false,
              reason: 'Instagram is using the Facebook app id; it needs the Instagram App ID.',
            },
            { headers: { 'Cache-Control': 'private, max-age=300' } },
          );
        }
      }
    }

    return NextResponse.json(
      { available: true, reason: null },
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
