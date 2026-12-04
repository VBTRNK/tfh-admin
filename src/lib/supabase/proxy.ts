import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { hardenAuthCookieOptions, shouldUseSecureCookies } from "./cookies";
import { getSupabasePublicEnv } from "./env";

export async function updateSession(request: NextRequest, requestHeaders: Headers) {
  let response = NextResponse.next({ request: { headers: requestHeaders } });
  const env = getSupabasePublicEnv();
  if (!env) {
    return response;
  }

  const isSecure = shouldUseSecureCookies(
    request.headers.get("x-forwarded-proto"),
    request.nextUrl.protocol,
  );

  const supabase = createServerClient(env.url, env.publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request: { headers: requestHeaders } });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, hardenAuthCookieOptions(options, isSecure));
        }
      },
    },
  });

  // Refreshes expired access tokens before Server Components render.
  // Fails silently if the token is missing or invalid; pages enforce auth via getUser().
  await supabase.auth.getClaims();

  return response;
}
