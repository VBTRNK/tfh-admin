import type { NextRequest } from "next/server";
import { buildContentSecurityPolicy, createNonce } from "@/lib/csp";
import { updateSession } from "@/lib/supabase/proxy";

// The only source of the Content-Security-Policy header (ADR-007): vercel.json
// sets the other security headers but no CSP, so a response carries exactly one.
export async function proxy(request: NextRequest) {
  const nonce = createNonce();
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    isDevelopment: process.env.NODE_ENV === "development",
  });

  // Next.js takes the nonce from the CSP header and puts it on its scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);

  const response = await updateSession(request, requestHeaders);
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  // Auth and admin pages must never be cached by browsers or intermediaries (ADR-003).
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

// Skips only build assets under /_next/static/ and the image optimizer at
// /_next/image, which never answer with HTML. A prefix without the slash or
// the end anchor would also skip HTML 404s such as /_next/static-example, and
// /favicon.ico is an HTML 404 while the app has no icon.
export const config = {
  matcher: ["/((?!_next/static/|_next/image$).*)"],
};
