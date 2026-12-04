import type { User } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { createServerSupabaseClient, type ServerSupabaseClient } from "@/lib/supabase/server";

export type AccessStatus = "unauthenticated" | "none" | "active" | "revoked";

export type MyAccess = {
  status: AccessStatus;
  granted: boolean;
  granted_at: string | null;
  revoked_at: string | null;
};

export type AuthContext =
  | { state: "unconfigured" }
  | { state: "unauthenticated" }
  | { state: "denied"; user: User; access: MyAccess; supabase: ServerSupabaseClient }
  | { state: "admin"; user: User; access: MyAccess; supabase: ServerSupabaseClient };

const DENIED_FALLBACK: MyAccess = {
  status: "none",
  granted: false,
  granted_at: null,
  revoked_at: null,
};

function parseMyAccess(raw: unknown): MyAccess {
  if (!raw || typeof raw !== "object") {
    return DENIED_FALLBACK;
  }
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (
    status !== "unauthenticated" &&
    status !== "none" &&
    status !== "active" &&
    status !== "revoked"
  ) {
    return DENIED_FALLBACK;
  }
  const granted = obj.granted === true && status === "active";
  const granted_at = typeof obj.granted_at === "string" ? obj.granted_at : null;
  const revoked_at = typeof obj.revoked_at === "string" ? obj.revoked_at : null;
  return { status, granted, granted_at, revoked_at };
}

export async function getAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return { state: "unconfigured" };
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return { state: "unauthenticated" };
  }

  const { data, error: accessError } = await supabase.schema("tfh_admin").rpc("my_access");

  if (accessError) {
    return { state: "denied", user, access: DENIED_FALLBACK, supabase };
  }

  const access = parseMyAccess(data);
  if (!access.granted) {
    return { state: "denied", user, access, supabase };
  }

  return { state: "admin", user, access, supabase };
}

export type AdminPageContext = {
  user: User;
  access: MyAccess;
  supabase: ServerSupabaseClient;
};

// Gate for admin Server Components. Returns null only when Supabase is not
// configured (previews); otherwise redirects unauthenticated users to /login
// and non-admins to /no-access.
export async function requireAdminPage(): Promise<AdminPageContext | null> {
  const ctx = await getAuthContext();
  if (ctx.state === "unconfigured") {
    return null;
  }
  if (ctx.state === "unauthenticated") {
    redirect("/login");
  }
  if (ctx.state === "denied") {
    redirect("/no-access");
  }
  return { user: ctx.user, access: ctx.access, supabase: ctx.supabase };
}

export type AdminActionResult =
  | { ok: true; user: User; access: MyAccess; supabase: ServerSupabaseClient }
  | { ok: false; error: string };

// Gate for admin Server Actions. Never redirects or leaks internal state.
export async function requireAdminAction(): Promise<AdminActionResult> {
  const ctx = await getAuthContext();
  if (ctx.state === "unconfigured") {
    return { ok: false, error: "TFH Admin is not configured." };
  }
  if (ctx.state === "unauthenticated") {
    return { ok: false, error: "Sign in required." };
  }
  if (ctx.state === "denied") {
    return { ok: false, error: "Access denied." };
  }
  return { ok: true, user: ctx.user, access: ctx.access, supabase: ctx.supabase };
}
