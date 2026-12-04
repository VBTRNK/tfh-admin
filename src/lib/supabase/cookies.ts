import type { CookieOptions } from "@supabase/ssr";

// Determines whether Set-Cookie headers must carry the Secure attribute.
// On Vercel (production) or behind any HTTPS terminator, cookies are always
// Secure. Plain HTTP loopback (next dev / local Playwright on 127.0.0.1) omits
// Secure so local requests work without TLS.
export function shouldUseSecureCookies(
  forwardedProto: string | null,
  protocol?: string,
  isVercel = process.env.VERCEL === "1",
): boolean {
  if (isVercel) return true;
  if (forwardedProto?.split(",")[0]?.trim().toLowerCase() === "https") return true;
  if (protocol === "https:") return true;
  return false;
}

// Enforces ADR-003 session cookie hygiene on every auth cookie written by the
// server: host-only (domain omitted so no sibling VibeTrunk subdomain receives
// it), HttpOnly (browser JS never reads session tokens), SameSite=Lax, and
// Secure on HTTPS/Vercel.
export function hardenAuthCookieOptions(
  options: CookieOptions | undefined,
  isSecure: boolean,
): CookieOptions {
  const safe: CookieOptions = { ...(options ?? {}) };
  delete safe.domain;
  return {
    ...safe,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: safe.path ?? "/",
  };
}
