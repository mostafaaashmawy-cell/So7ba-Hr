import type { NextConfig } from 'next';

const PRODUCTION_SUPABASE_HTTP_ORIGIN = 'https://uzlzukfrvnwkbvwdcusz.supabase.co';
const PRODUCTION_SUPABASE_WS_ORIGIN = 'wss://uzlzukfrvnwkbvwdcusz.supabase.co';

function buildCspHeaderValue(): string {
  const httpOrigins = new Set<string>([PRODUCTION_SUPABASE_HTTP_ORIGIN]);
  const wsOrigins = new Set<string>([PRODUCTION_SUPABASE_WS_ORIGIN]);

  const rawSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (rawSupabaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawSupabaseUrl);
    } catch {
      throw new Error(
        `[next.config.ts] Invalid NEXT_PUBLIC_SUPABASE_URL ("${rawSupabaseUrl}") while building Content-Security-Policy.`
      );
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(
        `[next.config.ts] NEXT_PUBLIC_SUPABASE_URL must use https:// or http:// (got "${parsed.protocol}").`
      );
    }
    httpOrigins.add(parsed.origin);
    const wsProtocol = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
    wsOrigins.add(`${wsProtocol}//${parsed.host}`);
  }

  const isDev = process.env.NODE_ENV === 'development';
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";
  const imgSrc = ['img-src', "'self'", 'data:', 'blob:', ...httpOrigins].join(' ');
  const connectSrc = ['connect-src', "'self'", ...httpOrigins, ...wsOrigins].join(' ');

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    imgSrc,
    "font-src 'self' data:",
    connectSrc,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

const securityHeaders = [
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'Permissions-Policy',
    value: 'geolocation=(self), camera=(), microphone=(), payment=(), usb=()',
  },
  {
    key: 'Content-Security-Policy',
    value: buildCspHeaderValue(),
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
