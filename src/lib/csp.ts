// The Content-Security-Policy, built per request in src/proxy.ts (ADR-007).
// Next.js reads the nonce from the CSP header and puts it on the scripts it
// renders, so pages that need it render dynamically.
//
// The browser never calls Supabase directly (ADR-003: sign-in and every
// database call run on the server), so connect-src stays `'self'` only.

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

type CspOptions = {
  nonce: string;
  isDevelopment: boolean;
};

export function buildContentSecurityPolicy({ nonce, isDevelopment }: CspOptions): string {
  const directives = [
    "default-src 'self'",
    // React's development build needs eval for its debugging aids; production never gets it.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDevelopment ? " 'unsafe-eval'" : ""}`,
    // The dev server injects styles inline; a nonce would disable 'unsafe-inline'.
    `style-src 'self' ${isDevelopment ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "connect-src 'self'",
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
