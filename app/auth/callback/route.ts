import { createServerClient } from '@supabase/ssr';
import type { EmailOtpType } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  'recovery',
  'email',
  'signup',
  'invite',
  'magiclink',
  'email_change',
]);

/**
 * Validates that `next` is a safe same-origin relative path (same approach as app/login/page.tsx).
 * Rejects absolute URLs, protocol-relative `//`, backslash `/\`, and `/platform-admin`.
 */
function sanitizeRelativeNextPath(rawNext: string | null): string {
  const fallback = '/reset-password';
  if (!rawNext) return fallback;
  const trimmed = rawNext.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed.includes('://') ||
    trimmed.startsWith('/platform-admin')
  ) {
    return fallback;
  }
  return trimmed;
}

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const tokenHash = requestUrl.searchParams.get('token_hash');
  const rawType = requestUrl.searchParams.get('type');
  const safeNextPath = sanitizeRelativeNextPath(requestUrl.searchParams.get('next'));

  const expiredUrl = new URL('/forgot-password?error=expired', requestUrl.origin);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.redirect(expiredUrl);
  }

  const pendingCookies: Array<{
    name: string;
    value: string;
    options?: Record<string, unknown>;
  }> = [];

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(
        cookiesToSet: Array<{
          name: string;
          value: string;
          options?: Record<string, unknown>;
        }>
      ) {
        cookiesToSet.forEach((cookie) => {
          request.cookies.set(cookie.name, cookie.value);
          pendingCookies.push(cookie);
        });
      },
    },
  });

  let verified = false;

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      verified = true;
    }
  } else if (tokenHash) {
    const otpType: EmailOtpType =
      rawType && ALLOWED_OTP_TYPES.has(rawType as EmailOtpType)
        ? (rawType as EmailOtpType)
        : 'recovery';
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: otpType,
    });
    if (!error) {
      verified = true;
    }
  }

  if (!verified) {
    return NextResponse.redirect(expiredUrl);
  }

  const destinationUrl = new URL(safeNextPath, requestUrl.origin);
  const response = NextResponse.redirect(destinationUrl);
  for (const { name, value, options } of pendingCookies) {
    response.cookies.set(name, value, options);
  }

  return response;
}
