import type { NextConfig } from 'next';

function buildCspHeaderValue(): string {
  let supabaseHttpOrigin = '';
  let supabaseWsOrigin = '';

  const rawSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (rawSupabaseUrl) {
    try {
      const parsed = new URL(rawSupabaseUrl);
      supabaseHttpOrigin = parsed.origin;
      const wsProtocol = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
      supabaseWsOrigin = `${wsProtocol}//${parsed.host}`;
    } catch {
      // Leave empty if malformed; 'self' remains enforced
    }
  }

  const isDev = process.env.NODE_ENV === 'development';
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";
  const imgSrc = ['img-src', "'self'", 'data:', 'blob:', supabaseHttpOrigin]
    .filter(Boolean)
    .join(' ');
  const connectSrc = ['connect-src', "'self'", supabaseHttpOrigin, supabaseWsOrigin]
    .filter(Boolean)
    .join(' ');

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
