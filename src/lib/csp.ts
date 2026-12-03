// The Content-Security-Policy, built per request in src/proxy.ts (ADR-007).
// Next.js reads the nonce from the CSP header and puts it on the
// scripts it renders, so pages that need it render dynamically.

// The shared VibeTrunk Supabase project: the fallback when the variable is unset
// (previews have no Supabase variables, ADR-005).
export const DEFAULT_SUPABASE_ORIGIN = "https://cfkdtgjmqpgpatbvfxau.supabase.co";

// A DNS name or IPv4 address as the URL parser leaves it: lower-case labels of
// letters, digits and inner hyphens. The parser keeps `*`, `;`, `,` and quotes
// in a hostname, so `new URL()` alone would let a wildcard or a second
// directive into connect-src.
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

// Only one concrete origin may reach connect-src: https, or http in local
// development; no credentials. Anything else falls back to the default.
export function supabaseOrigin(value: string | undefined, { allowHttp = false } = {}): string {
  if (!value) return DEFAULT_SUPABASE_ORIGIN;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return DEFAULT_SUPABASE_ORIGIN;
  }
  const schemeAllowed = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
  if (!schemeAllowed || url.username || url.password || !HOSTNAME.test(url.hostname)) {
    return DEFAULT_SUPABASE_ORIGIN;
  }
  return url.origin;
}

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

type CspOptions = {
  nonce: string;
  isDevelopment: boolean;
  supabaseUrl: string | undefined;
};

export function buildContentSecurityPolicy({
  nonce,
  isDevelopment,
  supabaseUrl,
}: CspOptions): string {
  const directives = [
    "default-src 'self'",
    // React's development build needs eval for its debugging aids; production never gets it.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDevelopment ? " 'unsafe-eval'" : ""}`,
    // The dev server injects styles inline; a nonce would disable 'unsafe-inline'.
    `style-src 'self' ${isDevelopment ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    `connect-src 'self' ${supabaseOrigin(supabaseUrl, { allowHttp: isDevelopment })}`,
    "img-src 'self' data:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  // The dev server runs on plain http, where an upgrade would break every request.
  if (!isDevelopment) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
