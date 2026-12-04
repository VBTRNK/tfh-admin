"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/auth/gate";
import type { ActionState } from "./auth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeInputLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export async function createPlayerAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const displayName = normalizeInputLabel(String(formData.get("display_name") ?? ""));
  if (displayName.length < 1 || displayName.length > 120) {
    return { error: "Display name must be 1 to 120 characters." };
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("create_player", {
    p_display_name: displayName,
  });

  if (error) {
    if (error.code === "23505") {
      return { error: "A player with that name already exists." };
    }
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not create player." };
  }

  revalidatePath("/players");
  return { success: "Player created." };
}

export async function renamePlayerAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const playerId = String(formData.get("player_id") ?? "").trim();
  const displayName = normalizeInputLabel(String(formData.get("display_name") ?? ""));
  if (!UUID_RE.test(playerId)) {
    return { error: "Invalid player." };
  }
  if (displayName.length < 1 || displayName.length > 120) {
    return { error: "Display name must be 1 to 120 characters." };
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("rename_player", {
    p_player_id: playerId,
    p_display_name: displayName,
  });

  if (error) {
    if (error.code === "23505") {
      return { error: "Another player already has that name." };
    }
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not rename player." };
  }

  revalidatePath("/players");
  return { success: "Player renamed." };
}

export async function addAliasAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const playerId = String(formData.get("player_id") ?? "").trim();
  const alias = normalizeInputLabel(String(formData.get("alias") ?? ""));
  if (!UUID_RE.test(playerId)) {
    return { error: "Invalid player." };
  }
  if (alias.length < 1 || alias.length > 120) {
    return { error: "Alias must be 1 to 120 characters." };
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("add_player_alias", {
    p_player_id: playerId,
    p_alias: alias,
  });

  if (error) {
    if (error.code === "23505") {
      return { error: "That alias is already assigned." };
    }
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not add alias." };
  }

  revalidatePath("/players");
  return { success: "Alias added." };
}

export async function removeAliasAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const aliasId = String(formData.get("alias_id") ?? "").trim();
  if (!UUID_RE.test(aliasId)) {
    return { error: "Invalid alias." };
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("remove_player_alias", {
    p_alias_id: aliasId,
  });

  if (error) {
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not remove alias." };
  }

  revalidatePath("/players");
  return { success: "Alias removed." };
}
