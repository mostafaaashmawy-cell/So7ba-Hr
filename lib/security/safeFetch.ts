import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';

export const MAX_MAPS_URL_LENGTH = 2048;
export const MAX_REDIRECT_HOPS = 5;
export const TOTAL_FETCH_TIMEOUT_MS = 5000;
export const MAX_HTML_BYTES = 1024 * 1024; // 1 MB stream cap

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_LIMIT_MAX_REQUESTS = 20;

const EXACT_ALLOWED_HOSTS = new Set([
  'google.com',
  'www.google.com',
  'maps.google.com',
  // Justified: Egyptian SMEs frequently copy links from google.com.eg / maps.google.com.eg
  'google.com.eg',
  'www.google.com.eg',
  'maps.google.com.eg',
  'maps.app.goo.gl',
]);

export type SafeFetchErrorCode =
  | 'INVALID_URL'
  | 'DISALLOWED_HOST'
  | 'PRIVATE_ADDRESS'
  | 'DNS_FAILURE'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'COORDS_NOT_FOUND';

export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;
  readonly httpStatus: number;

  constructor(code: SafeFetchErrorCode, message: string, httpStatus = 400) {
    super(message);
    this.name = 'SafeFetchError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface DnsLookupEntry {
  address: string;
  family?: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupEntry[]>;
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface SafeResolveOptions {
  lookupFn?: DnsLookupFn;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface ResolvedCoordinatesResult {
  lat: number;
  lng: number;
  resolvedUrl: string;
}

function isValidCoordinatePair(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Extracts coordinates strictly from `@lat,lng` or `!3d<lat>!4d<lng>` patterns
 * (used on final redirected URLs and `og:url` metadata so server-geolocated HTML
 * fallback coordinates are never returned).
 */
export function extractUrlOnlyCoordinates(str: string): { lat: number; lng: number } | null {
  if (!str) return null;

  // 1. Check !3d...4d... (Google Maps embedded pin coordinate format)
  const embedMatch = str.match(/!3d([-+]?\d{1,3}\.\d+)!4d([-+]?\d{1,3}\.\d+)/);
  if (embedMatch) {
    const lat = parseFloat(embedMatch[1]);
    const lng = parseFloat(embedMatch[2]);
    if (isValidCoordinatePair(lat, lng)) return { lat, lng };
  }

  // 2. Check @lat,lng (Google Maps viewport/pin URL format)
  const atMatch = str.match(/@([-+]?\d{1,3}\.\d+),([-+]?\d{1,3}\.\d+)/);
  if (atMatch) {
    const lat = parseFloat(atMatch[1]);
    const lng = parseFloat(atMatch[2]);
    if (isValidCoordinatePair(lat, lng)) return { lat, lng };
  }

  return null;
}

/**
 * Extracts latitude/longitude from a Google Maps URL or raw "lat, lng" pair.
 */
export function extractCoordinates(str: string): { lat: number; lng: number } | null {
  if (!str) return null;

  const strictCoords = extractUrlOnlyCoordinates(str);
  if (strictCoords) return strictCoords;

  // 3. Check ?q=lat,lng or ?ll=lat,lng or ?center=lat,lng or destination=lat,lng
  const queryMatch = str.match(
    /[?&](?:q|ll|destination|query|center)=([-+]?\d{1,3}\.\d+)(?:,|%2C|\s)+([-+]?\d{1,3}\.\d+)/i
  );
  if (queryMatch) {
    const lat = parseFloat(queryMatch[1]);
    const lng = parseFloat(queryMatch[2]);
    if (isValidCoordinatePair(lat, lng)) return { lat, lng };
  }

  // 4. Check /place/lat,lng or /search/lat,lng
  const placeMatch = str.match(
    /\/(?:place|search)\/([-+]?\d{1,3}\.\d+)(?:,|%2C|\s)+([-+]?\d{1,3}\.\d+)/i
  );
  if (placeMatch) {
    const lat = parseFloat(placeMatch[1]);
    const lng = parseFloat(placeMatch[2]);
    if (isValidCoordinatePair(lat, lng)) return { lat, lng };
  }

  // 5. Direct coordinate pair: "30.0444, 31.2357"
  const directMatch = str.match(/^\s*([-+]?\d{1,3}\.\d+)(?:,|%2C|\s)+([-+]?\d{1,3}\.\d+)\s*$/i);
  if (directMatch) {
    const lat = parseFloat(directMatch[1]);
    const lng = parseFloat(directMatch[2]);
    if (isValidCoordinatePair(lat, lng)) return { lat, lng };
  }

  return null;
}

function isIpLiteralHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (hostname.startsWith('[') || hostname.endsWith(']')) return true;
  if (net.isIP(hostname) !== 0) return true;
  // Block integer, hex, or octal IPv4 forms (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/i.test(hostname)) {
    return true;
  }
  return false;
}

/**
 * Validates that a URL is an HTTPS Google Maps link on the strict host allowlist.
 */
export function validateMapsUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string') {
    throw new SafeFetchError('INVALID_URL', 'Invalid URL format', 400);
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_MAPS_URL_LENGTH) {
    throw new SafeFetchError('INVALID_URL', 'Invalid or oversized URL', 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SafeFetchError('INVALID_URL', 'Invalid URL syntax', 400);
  }

  if (parsed.protocol !== 'https:') {
    throw new SafeFetchError('INVALID_URL', 'Only HTTPS Google Maps links are allowed', 400);
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SafeFetchError('INVALID_URL', 'URL credentials are not allowed', 400);
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throw new SafeFetchError('INVALID_URL', 'Non-standard ports are not allowed', 400);
  }

  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!normalizedHost || isIpLiteralHostname(normalizedHost)) {
    throw new SafeFetchError('DISALLOWED_HOST', 'IP-literal hostnames are not allowed', 400);
  }

  if (EXACT_ALLOWED_HOSTS.has(normalizedHost)) {
    return parsed;
  }

  if (
    normalizedHost === 'goo.gl' &&
    (parsed.pathname === '/maps' || parsed.pathname.startsWith('/maps/'))
  ) {
    return parsed;
  }

  if (
    normalizedHost === 'g.co' &&
    (parsed.pathname === '/kgs' || parsed.pathname.startsWith('/kgs/'))
  ) {
    return parsed;
  }

  throw new SafeFetchError('DISALLOWED_HOST', 'Only Google Maps domains are allowed', 400);
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function inIpv4Cidr(ipUint32: number, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv4ToUint32(baseIp);
  if (base === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipUint32 & mask) >>> 0 === (base & mask) >>> 0;
}

function isBlockedIpv4Uint32(ipUint32: number): boolean {
  return (
    inIpv4Cidr(ipUint32, '0.0.0.0', 8) || // Unspecified / "this network"
    inIpv4Cidr(ipUint32, '10.0.0.0', 8) || // RFC 1918 private
    inIpv4Cidr(ipUint32, '100.64.0.0', 10) || // CGNAT (RFC 6598)
    inIpv4Cidr(ipUint32, '127.0.0.0', 8) || // Loopback
    inIpv4Cidr(ipUint32, '169.254.0.0', 16) || // Link-local & cloud metadata (169.254.169.254)
    inIpv4Cidr(ipUint32, '172.16.0.0', 12) || // RFC 1918 private
    inIpv4Cidr(ipUint32, '192.0.0.0', 24) || // IETF protocol assignments
    inIpv4Cidr(ipUint32, '192.0.2.0', 24) || // TEST-NET-1
    inIpv4Cidr(ipUint32, '192.168.0.0', 16) || // RFC 1918 private
    inIpv4Cidr(ipUint32, '198.18.0.0', 15) || // Benchmarking
    inIpv4Cidr(ipUint32, '198.51.100.0', 24) || // TEST-NET-2
    inIpv4Cidr(ipUint32, '203.0.113.0', 24) || // TEST-NET-3
    inIpv4Cidr(ipUint32, '224.0.0.0', 4) || // Multicast (224.0.0.0/4)
    inIpv4Cidr(ipUint32, '240.0.0.0', 4) // Reserved & broadcast (240.0.0.0/4)
  );
}

function parseIpv6ToGroups(rawIp: string): Uint16Array | null {
  // Strip IPv6 zone index if present (e.g. fe80::1%eth0) — zone-indexed addresses are link-local anyway
  const zoneIdx = rawIp.indexOf('%');
  const ip = (zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp).toLowerCase();
  if (!ip) return null;

  let working = ip;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:169.254.169.254) into two 16-bit hex groups
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    const v4 = parseIpv4ToUint32(ipv4Part);
    if (v4 === null) return null;
    const highHex = ((v4 >>> 16) & 0xffff).toString(16);
    const lowHex = (v4 & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${highHex}:${lowHex}`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':')
      : [];

  if (doubleColonParts.length === 1 && left.length !== 8) return null;
  if (doubleColonParts.length === 2 && left.length + right.length >= 8) return null;

  const zeroFillCount = doubleColonParts.length === 2 ? 8 - (left.length + right.length) : 0;
  const fullParts = [...left, ...Array<string>(zeroFillCount).fill('0'), ...right];
  if (fullParts.length !== 8) return null;

  const groups = new Uint16Array(8);
  for (let i = 0; i < 8; i++) {
    const token = fullParts[i];
    if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
    groups[i] = parseInt(token, 16);
  }
  return groups;
}

/**
 * Returns true if the given IPv4 or IPv6 address is private, loopback, link-local,
 * CGNAT, multicast, unspecified, metadata, mapped IPv4, NAT64, or malformed.
 */
export function isBlockedIpAddress(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return true;
  const trimmed = ip.trim();
  if (trimmed.includes('%')) {
    // Zone-indexed IPv6 addresses are always local-scope
    return true;
  }

  const family = net.isIP(trimmed);
  if (family === 4) {
    const v4 = parseIpv4ToUint32(trimmed);
    return v4 === null ? true : isBlockedIpv4Uint32(v4);
  }

  if (family === 6) {
    const g = parseIpv6ToGroups(trimmed);
    if (!g) return true;

    const allZeroPrefix64 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0;
    const isUnspecified =
      allZeroPrefix64 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0;
    const isLoopback =
      allZeroPrefix64 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
    if (isUnspecified || isLoopback) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::/96 (deprecated IPv4-compatible IPv6)
    if (allZeroPrefix64 && g[4] === 0 && (g[5] === 0xffff || g[5] === 0)) {
      return true;
    }

    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64 well-known & local-use prefixes)
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 1)
    ) {
      return true;
    }

    // 100::/64 (Discard-Only RFC 6666)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;

    // 2001:db8::/32 (Documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

    // fc00::/7 (Unique Local Addresses fc00:: - fdff::)
    if ((g[0] & 0xfe00) === 0xfc00) return true;

    // fe80::/10 (Link-Local) and fec0::/10 (deprecated Site-Local)
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;

    // ff00::/8 (Multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

const defaultLookup: DnsLookupFn = async (hostname: string) => {
  return dnsLookup(hostname, { all: true, verbatim: true });
};

/**
 * NOTE ON DNS REBINDING:
 * `assertPublicHostname` resolves DNS immediately prior to `fetch()`. Because standard
 * `fetch()` performs its own connection resolution under the hood, a tiny theoretical
 * TOCTOU DNS-rebinding window exists if an attacker controls the authoritative DNS server.
 * Here, the primary defence is the strict HTTPS Google-owned hostname allowlist above
 * (`google.com`, `maps.app.goo.gl`, `goo.gl/maps`, `g.co/kgs`) combined with TLS cert verification.
 */
async function assertPublicHostname(hostname: string, lookupFn: DnsLookupFn): Promise<void> {
  let records: DnsLookupEntry[];
  try {
    records = await lookupFn(hostname);
  } catch {
    throw new SafeFetchError('DNS_FAILURE', 'Could not resolve target hostname', 422);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SafeFetchError('DNS_FAILURE', 'No DNS records returned for hostname', 422);
  }

  for (const record of records) {
    if (!record?.address || isBlockedIpAddress(record.address)) {
      throw new SafeFetchError(
        'PRIVATE_ADDRESS',
        'Target resolved to a disallowed network address',
        400
      );
    }
  }
}

async function readBoundedHtml(response: Response, maxBytes: number): Promise<string> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (
    !contentType.includes('text/html') &&
    !contentType.includes('application/xhtml+xml')
  ) {
    return '';
  }

  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let bytesRead = 0;
  let text = '';

  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;

      const remaining = maxBytes - bytesRead;
      if (value.byteLength > remaining) {
        text += decoder.decode(value.subarray(0, remaining), { stream: false });
        bytesRead += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }

      text += decoder.decode(value, { stream: true });
      bytesRead += value.byteLength;
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  return text;
}

/**
 * Extracts coordinates from a validated Google Maps redirect/final URL:
 * accepts `!3d..!4d..`, `@lat,lng`, and explicit dropped-pin query params `q=lat,lng` / `ll=lat,lng`.
 * NEVER called on page HTML.
 */
function extractFinalUrlCoordinates(url: URL): { lat: number; lng: number } | null {
  const urlStr = url.toString();
  const pathCoords = extractUrlOnlyCoordinates(urlStr);
  if (pathCoords) return pathCoords;

  for (const paramKey of ['q', 'll']) {
    const rawVal = url.searchParams.get(paramKey);
    if (!rawVal) continue;
    const match = rawVal
      .trim()
      .match(/^(?:loc:)?([-+]?\d{1,3}\.\d+)\s*,\s*([-+]?\d{1,3}\.\d+)$/i);
    if (match) {
      const lat = parseFloat(match[1]);
      const lng = parseFloat(match[2]);
      if (isValidCoordinatePair(lat, lng)) {
        return { lat, lng };
      }
    }
  }

  return null;
}

/**
 * Extracts coordinates strictly from `<meta property="og:url" ...>` using `@lat,lng`
 * or `!3d..!4d..`. Whole-page HTML scanning is intentionally forbidden because Google
 * Maps embeds the server IP's default viewport (e.g. Virginia, USA on Vercel) in page scripts.
 */
function extractCoordinatesFromOgUrl(htmlText: string): ResolvedCoordinatesResult | null {
  if (!htmlText) return null;

  const ogMatch =
    htmlText.match(/<meta[^>]*property=["']og:url["'][^>]*content=["']([^"']+)["']/i) ||
    htmlText.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:url["']/i);

  if (ogMatch?.[1]) {
    const ogCoords = extractUrlOnlyCoordinates(ogMatch[1]);
    if (ogCoords) {
      return { lat: ogCoords.lat, lng: ogCoords.lng, resolvedUrl: ogMatch[1] };
    }
  }

  return null;
}

/**
 * Safely resolves latitude/longitude from a user-supplied Google Maps link or coordinate string.
 */
export async function resolveMapsCoordinates(
  rawInput: string,
  options: SafeResolveOptions = {}
): Promise<ResolvedCoordinatesResult> {
  if (typeof rawInput !== 'string') {
    throw new SafeFetchError('INVALID_URL', 'URL is required', 400);
  }
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > MAX_MAPS_URL_LENGTH) {
    throw new SafeFetchError('INVALID_URL', 'Invalid or oversized URL', 400);
  }

  // 1. Plain "lat, lng" coordinate pairs return immediately with zero network fetches.
  //    For URLs, validate the scheme and Google Maps host allowlist FIRST, then check for
  //    embedded coordinates before making any DNS/HTTP call.
  const isRawCoordPair = /^\s*[-+]?\d{1,3}\.\d+(?:,|%2C|\s)+[-+]?\d{1,3}\.\d+\s*$/i.test(trimmed);
  if (isRawCoordPair) {
    const rawCoords = extractCoordinates(trimmed);
    if (rawCoords) {
      return {
        lat: rawCoords.lat,
        lng: rawCoords.lng,
        resolvedUrl: trimmed,
      };
    }
  }

  let currentUrl = validateMapsUrl(trimmed);

  const directCoords = extractCoordinates(currentUrl.toString());
  if (directCoords) {
    return {
      lat: directCoords.lat,
      lng: directCoords.lng,
      resolvedUrl: currentUrl.toString(),
    };
  }

  const lookupFn = options.lookupFn ?? defaultLookup;
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? TOTAL_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECT_HOPS;

  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new SafeFetchError('TIMEOUT', 'Timed out resolving Google Maps link', 504);
    }

    await assertPublicHostname(currentUrl.hostname.toLowerCase().replace(/\.$/, ''), lookupFn);

    let response: Response;
    try {
      response = await fetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, remainingMs)),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9',
        },
      });
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        (err.name === 'TimeoutError' || err.name === 'AbortError')
      ) {
        throw new SafeFetchError('TIMEOUT', 'Timed out resolving Google Maps link', 504);
      }
      throw new SafeFetchError('UPSTREAM_ERROR', 'Failed to reach Google Maps URL', 502);
    }

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      // Cancel any unread redirect body immediately
      await response.body?.cancel().catch(() => undefined);

      if (hop === maxRedirects) {
        throw new SafeFetchError(
          'TOO_MANY_REDIRECTS',
          'Too many redirects while resolving Google Maps link',
          422
        );
      }

      const locationHeader = response.headers.get('location');
      if (!locationHeader) {
        throw new SafeFetchError('UPSTREAM_ERROR', 'Redirect missing Location header', 422);
      }

      let resolvedNext: URL;
      try {
        resolvedNext = new URL(locationHeader, currentUrl);
      } catch {
        throw new SafeFetchError('INVALID_URL', 'Invalid redirect target URL', 400);
      }

      // Re-validate every redirect hop against scheme, port, IP-literal, and host allowlist rules
      currentUrl = validateMapsUrl(resolvedNext.toString());

      // If the validated redirect URL embeds @lat,lng, !3d..!4d.., or explicit ?q=/?ll= coords, return immediately
      const hopCoords = extractFinalUrlCoordinates(currentUrl);
      if (hopCoords) {
        return {
          lat: hopCoords.lat,
          lng: hopCoords.lng,
          resolvedUrl: currentUrl.toString(),
        };
      }

      continue;
    }

    const finalUrlStr = currentUrl.toString();
    const urlCoords = extractFinalUrlCoordinates(currentUrl);
    if (urlCoords) {
      await response.body?.cancel().catch(() => undefined);
      return {
        lat: urlCoords.lat,
        lng: urlCoords.lng,
        resolvedUrl: finalUrlStr,
      };
    }

    const htmlText = await readBoundedHtml(response, maxBytes);
    const ogResolved = extractCoordinatesFromOgUrl(htmlText);
    if (ogResolved) {
      return ogResolved;
    }

    throw new SafeFetchError(
      'COORDS_NOT_FOUND',
      'Please paste a Google Maps link that contains coordinates (@lat,lng) / يرجى لصق رابط خرائط جوجل يحتوي على إحداثيات الموقع',
      422
    );
  }

  throw new SafeFetchError(
    'TOO_MANY_REDIRECTS',
    'Too many redirects while resolving Google Maps link',
    422
  );
}

// Best-effort per-instance, per-user sliding-window rate limiter (20 requests / 5 minutes / user)
const userRequestLog = new Map<string, number[]>();

export function checkMapsResolveRateLimit(
  userId: string,
  nowMs: number = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = (userRequestLog.get(userId) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    userRequestLog.set(userId, recent);
    const oldest = recent[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  recent.push(nowMs);
  userRequestLog.set(userId, recent);

  // Opportunistic pruning when map grows beyond 500 users
  if (userRequestLog.size > 500) {
    for (const [key, timestamps] of userRequestLog.entries()) {
      const filtered = timestamps.filter((ts) => ts > cutoff);
      if (filtered.length === 0) {
        userRequestLog.delete(key);
      } else {
        userRequestLog.set(key, filtered);
      }
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}
