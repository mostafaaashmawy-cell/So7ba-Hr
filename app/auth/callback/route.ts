import { createServerClient } from '@supabase/ssr';
import type { EmailOtpType } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import { sanitizeRelativeRedirect } from '@/lib/utils/safeRedirect';

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  'recovery',
  'email',
  'signup',
  'invite',
  'magiclink',
  'email_change',
]);

const PASSWORD_RECOVERY_COOKIE = 'so7ba_pw_recovery';

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const tokenHash = requestUrl.searchParams.get('token_hash');
  const rawType = requestUrl.searchParams.get('type');
  const safeNextPath = sanitizeRelativeRedirect(
    requestUrl.searchParams.get('next'),
    requestUrl.origin,
    '/reset-password'
  );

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
  let isRecoveryFlow = false;

  if (tokenHash) {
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
      isRecoveryFlow = otpType === 'recovery';
    }
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      verified = true;
      isRecoveryFlow = rawType === 'recovery';
    }
  }

  if (!verified) {
    return NextResponse.redirect(expiredUrl);
  }

  const destinationUrl = new URL(safeNextPath, requestUrl.origin);
  if (destinationUrl.origin !== requestUrl.origin) {
    return NextResponse.redirect(expiredUrl);
  }

  const response = NextResponse.redirect(destinationUrl);
  for (const { name, value, options } of pendingCookies) {
    response.cookies.set(name, value, options);
  }

  if (isRecoveryFlow) {
    response.cookies.set(PASSWORD_RECOVERY_COOKIE, '1', {
      path: '/reset-password',
      maxAge: 600, // 10 minutes
      sameSite: 'lax',
      secure: requestUrl.protocol === 'https:',
      httpOnly: false,
    });
  }

  return response;
}
