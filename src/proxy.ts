import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, createNonce } from "@/lib/csp";

// The only source of the Content-Security-Policy header (ADR-007): vercel.json
// sets the other security headers but no CSP, so a response carries exactly one.
export function proxy(request: NextRequest) {
  const nonce = createNonce();
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    isDevelopment: process.env.NODE_ENV === "development",
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  });

  // Next.js takes the nonce from the CSP header and puts it on its scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  return response;
}

// Skips only build assets under /_next/static/ and the image optimizer at
// /_next/image, which never answer with HTML. A prefix without the slash or
// the end anchor would also skip HTML 404s such as /_next/static-example, and
// /favicon.ico is an HTML 404 while the app has no icon.
export const config = {
  matcher: ["/((?!_next/static/|_next/image$).*)"],
};
