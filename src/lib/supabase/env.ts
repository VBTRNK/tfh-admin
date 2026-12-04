export type SupabasePublicEnv = {
  url: string;
  publishableKey: string;
};

// Previews intentionally omit Supabase environment variables (ADR-005).
// Read via a runtime reference on the server so the same production build
// respects runtime environment variables and never inlines values into bundles.
export function getSupabasePublicEnv(): SupabasePublicEnv | null {
  const runtimeEnv = process.env;
  const url = runtimeEnv["NEXT_PUBLIC_SUPABASE_URL"]?.trim();
  const publishableKey = runtimeEnv["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]?.trim();

  if (!url || !publishableKey) {
    return null;
  }

  return { url, publishableKey };
}
