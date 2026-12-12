import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  SafeFetchError,
  checkMapsResolveRateLimit,
  resolveMapsCoordinates,
} from '@/lib/security/safeFetch';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { success: false, code: 'UNAUTHORIZED', error: 'Authentication required' },
        { status: 401 }
      );
    }

    const rate = checkMapsResolveRateLimit(user.id);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          success: false,
          code: 'RATE_LIMITED',
          error: 'Too many requests. Please try again in a few minutes.',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSeconds) },
        }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, code: 'INVALID_JSON', error: 'Invalid JSON request body' },
        { status: 400 }
      );
    }

    const rawUrl =
      body && typeof body === 'object' && 'url' in body && typeof body.url === 'string'
        ? body.url.trim()
        : '';

    if (!rawUrl) {
      return NextResponse.json(
        { success: false, code: 'INVALID_URL', error: 'Google Maps URL is required' },
        { status: 400 }
      );
    }

    const resolved = await resolveMapsCoordinates(rawUrl);

    return NextResponse.json({
      success: true,
      lat: resolved.lat,
      lng: resolved.lng,
      resolvedUrl: resolved.resolvedUrl,
    });
  } catch (err: unknown) {
    if (err instanceof SafeFetchError) {
      return NextResponse.json(
        {
          success: false,
          code: err.code,
          error: err.message,
        },
        { status: err.httpStatus }
      );
    }

    // Log server-side only; never echo raw upstream errors or internal addresses
    console.error('[resolve-maps-url] Unexpected error:', err instanceof Error ? err.name : 'Unknown');
    return NextResponse.json(
      {
        success: false,
        code: 'RESOLVE_FAILED',
        error: 'Could not resolve coordinates from the provided link',
      },
      { status: 500 }
    );
  }
}
