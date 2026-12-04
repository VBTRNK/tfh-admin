import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { hardenAuthCookieOptions, shouldUseSecureCookies } from "./cookies";
import { getSupabasePublicEnv } from "./env";

export async function createServerSupabaseClient() {
  const env = getSupabasePublicEnv();
  if (!env) {
    return null;
  }

  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
  const isSecure = shouldUseSecureCookies(requestHeaders.get("x-forwarded-proto"));

  return createServerClient(env.url, env.publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, hardenAuthCookieOptions(options, isSecure));
          }
        } catch {
          // Server Components cannot mutate cookies; src/proxy.ts persists
          // refreshes before rendering, while Server Actions set directly.
        }
      },
    },
  });
}

export type ServerSupabaseClient = NonNullable<
  Awaited<ReturnType<typeof createServerSupabaseClient>>
>;
