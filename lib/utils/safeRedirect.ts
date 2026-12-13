const RAW_CONTROL_OR_BACKSLASH_RE = /[\u0000-\u001F\u007F\\]/;
const ENCODED_CONTROL_OR_BACKSLASH_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i;

/**
 * Strictly validates that `rawNext` is a same-origin relative path on `origin`.
 *
 * Defends against open-redirect payloads such as:
 * - `//evil.com`, `https://evil.com`, `http:evil.com`
 * - `/%09/evil.com`, `/\t/evil.com`, `/%0a/evil.com` (WHATWG URL tab/newline stripping)
 * - `/\evil.com`, `/%5cevil.com` (backslash normalization)
 * - `/platform-admin` privilege-boundary redirects
 */
export function sanitizeRelativeRedirect(
  rawNext: string | null | undefined,
  origin: string,
  fallback: string = '/dashboard/employee'
): string {
  if (!rawNext || typeof rawNext !== 'string') return fallback;

  // Check raw string BEFORE trim so leading/embedded control characters are rejected
  if (
    RAW_CONTROL_OR_BACKSLASH_RE.test(rawNext) ||
    ENCODED_CONTROL_OR_BACKSLASH_RE.test(rawNext)
  ) {
    return fallback;
  }

  const trimmed = rawNext.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('://')
  ) {
    return fallback;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return fallback;
  }

  if (
    RAW_CONTROL_OR_BACKSLASH_RE.test(decoded) ||
    !decoded.startsWith('/') ||
    decoded.startsWith('//') ||
    decoded.includes('://')
  ) {
    return fallback;
  }

  let baseOriginUrl: URL;
  let resolved: URL;
  try {
    baseOriginUrl = new URL(origin);
    resolved = new URL(trimmed, baseOriginUrl.origin);
  } catch {
    return fallback;
  }

  if (
    resolved.origin !== baseOriginUrl.origin ||
    resolved.host !== baseOriginUrl.host ||
    !resolved.pathname.startsWith('/') ||
    resolved.pathname.startsWith('//') ||
    RAW_CONTROL_OR_BACKSLASH_RE.test(resolved.pathname) ||
    resolved.pathname === '/platform-admin' ||
    resolved.pathname.startsWith('/platform-admin/')
  ) {
    return fallback;
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
