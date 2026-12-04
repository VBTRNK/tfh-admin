"use server";

import { redirect } from "next/navigation";
import { validatePasswordChange } from "@/lib/format";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export type ActionState = {
  error?: string;
  success?: string;
};

export async function signInAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return { error: "TFH Admin is not configured." };
  }

  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Enter both email and password." };
  }

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    return { error: "Invalid email or password." };
  }

  const { data: access } = await supabase.schema("tfh_admin").rpc("my_access");
  const granted =
    access !== null &&
    typeof access === "object" &&
    (access as Record<string, unknown>).granted === true &&
    (access as Record<string, unknown>).status === "active";

  redirect(granted ? "/" : "/no-access");
}

export async function signOutAction(): Promise<void> {
  const supabase = await createServerSupabaseClient();
  if (supabase) {
    // Local scope only (A21): Auth is shared across VibeTrunk tools, so signing
    // out of TFH must never revoke a user's session in another tool (e.g. FLUT).
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect("/login");
}

export async function changePasswordAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return { error: "TFH Admin is not configured." };
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user || !user.email) {
    return { error: "Sign in required." };
  }

  const currentPassword = String(formData.get("current_password") ?? "");
  const newPassword = String(formData.get("new_password") ?? "");
  const confirmPassword = String(formData.get("confirm_password") ?? "");

  const validationError = validatePasswordChange(currentPassword, newPassword, confirmPassword);
  if (validationError) {
    return { error: validationError };
  }

  const { error: verifyError } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (verifyError) {
    return { error: "Current password is incorrect." };
  }

  const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
  if (updateError) {
    return { error: "Could not update password." };
  }

  return { success: "Password updated." };
}
