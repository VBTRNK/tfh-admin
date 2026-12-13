"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/auth/gate";
import { normalizeRosterLabel, type DirectoryPlayer } from "@/lib/roster/parser";
import type { RegistrationStatus } from "@/lib/roster/diff";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set<RegistrationStatus>(["confirmed", "waitlisted", "withdrawn"]);

function cleanText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export type ConfirmRosterEntryInput = {
  playerId: string;
  status: RegistrationStatus;
  waitlistPosition: number | null;
  reason?: string | null;
};

export type AliasBindingInput = {
  playerId: string;
  alias: string;
};

export type ConfirmRosterInput = {
  sessionId: string;
  operationId: string;
  expectedRosterVersion: number;
  entries: ConfirmRosterEntryInput[];
  aliasesToAdd: AliasBindingInput[];
  reason?: string | null;
};

export type ConfirmRosterResult = {
  error?: string;
  staleConflict?: boolean;
  success?: string;
  summary?: {
    alreadyApplied: boolean;
    rosterVersion: number;
    confirmedCount: number;
    waitlistedCount: number;
    withdrawnCount: number;
    chargesCreated: number;
    chargesReversed: number;
    registrationsChanged: number;
    netChargesCents: number;
  };
};

export async function confirmRosterAction(input: ConfirmRosterInput): Promise<ConfirmRosterResult> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  if (!UUID_RE.test(input.sessionId)) {
    return { error: "Invalid session." };
  }
  if (!UUID_RE.test(input.operationId)) {
    return { error: "Invalid operation ID." };
  }
  if (!Number.isInteger(input.expectedRosterVersion) || input.expectedRosterVersion < 0) {
    return { error: "Invalid roster version." };
  }
  if (!Array.isArray(input.entries)) {
    return { error: "Invalid roster entries." };
  }

  const trimmedReason = input.reason ? cleanText(input.reason) : "";
  if (trimmedReason !== "" && (trimmedReason.length < 3 || trimmedReason.length > 500)) {
    return { error: "Reason must be 3 to 500 characters." };
  }

  const seenPlayers = new Set<string>();
  const rpcEntries: {
    player_id: string;
    status: RegistrationStatus;
    waitlist_position: number | null;
    reason?: string;
  }[] = [];

  for (const entry of input.entries) {
    if (!UUID_RE.test(entry.playerId)) {
      return { error: "Invalid player in roster." };
    }
    if (!VALID_STATUSES.has(entry.status)) {
      return { error: "Invalid registration status." };
    }
    if (seenPlayers.has(entry.playerId)) {
      return { error: "Duplicate player in roster payload." };
    }
    seenPlayers.add(entry.playerId);

    let waitlistPosition: number | null = null;
    if (entry.status === "waitlisted" && entry.waitlistPosition !== null) {
      if (
        !Number.isInteger(entry.waitlistPosition) ||
        entry.waitlistPosition < 1 ||
        entry.waitlistPosition > 500
      ) {
        return { error: "Waiting-list position must be a whole number from 1 to 500." };
      }
      waitlistPosition = entry.waitlistPosition;
    }

    const itemReason = entry.reason ? cleanText(entry.reason) : "";
    if (itemReason !== "" && (itemReason.length < 3 || itemReason.length > 500)) {
      return { error: "Entry reason must be 3 to 500 characters." };
    }

    rpcEntries.push({
      player_id: entry.playerId,
      status: entry.status,
      waitlist_position: waitlistPosition,
      ...(itemReason ? { reason: itemReason } : {}),
    });
  }

  // Save any new aliases requested while resolving unknown names in the preview.
  let aliasesSaved = 0;
  if (Array.isArray(input.aliasesToAdd) && input.aliasesToAdd.length > 0) {
    const seenAliases = new Set<string>();
    for (const binding of input.aliasesToAdd) {
      const alias = cleanText(binding.alias ?? "");
      if (!UUID_RE.test(binding.playerId) || alias.length < 1 || alias.length > 120) {
        return { error: "Invalid alias binding." };
      }
      const norm = normalizeRosterLabel(alias);
      if (seenAliases.has(norm)) continue;
      seenAliases.add(norm);

      const { error: aliasError } = await gate.supabase
        .schema("tfh_admin")
        .rpc("add_player_alias", {
          p_player_id: binding.playerId,
          p_alias: alias,
        });

      if (aliasError) {
        if (aliasError.code === "23505") {
          // Verify whether the alias is already assigned to this same player.
          const { data: existingAlias } = await gate.supabase
            .schema("tfh_admin")
            .from("player_aliases")
            .select("player_id")
            .eq("normalized_alias", norm)
            .maybeSingle<{ player_id: string }>();

          if (existingAlias?.player_id === binding.playerId) {
            continue;
          }
          return {
            error: "One of the selected aliases is already assigned to a different player.",
          };
        }
        if (aliasError.code === "42501") {
          return { error: "Access denied." };
        }
        return { error: "Could not save alias before confirming roster." };
      }
      aliasesSaved += 1;
    }
  }

  const { data, error } = await gate.supabase.schema("tfh_admin").rpc("confirm_roster", {
    p_session_id: input.sessionId,
    p_operation_id: input.operationId,
    p_entries: rpcEntries,
    p_expected_roster_version: input.expectedRosterVersion,
    p_reason: trimmedReason || null,
  });

  if (error) {
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    if (error.code === "40001") {
      return {
        staleConflict: true,
        error:
          "This session's roster changed since you opened this preview. Preview again to review the latest state before applying.",
      };
    }
    if (error.code === "22023") {
      return { error: error.message || "Invalid roster confirmation request." };
    }
    if (error.code === "23505") {
      return { error: "This operation ID was already used for a different action." };
    }
    return { error: "Could not confirm roster." };
  }

  const obj = (data ?? {}) as Record<string, unknown>;
  const summary = {
    alreadyApplied: obj.already_applied === true,
    rosterVersion: Number(obj.roster_version ?? input.expectedRosterVersion),
    confirmedCount: Number(obj.confirmed_count ?? 0),
    waitlistedCount: Number(obj.waitlisted_count ?? 0),
    withdrawnCount: Number(obj.withdrawn_count ?? 0),
    chargesCreated: Number(obj.charges_created ?? 0),
    chargesReversed: Number(obj.charges_reversed ?? 0),
    registrationsChanged: Number(obj.registrations_changed ?? 0),
    netChargesCents: Number(obj.net_charges_cents ?? 0),
  };

  revalidatePath("/");
  revalidatePath(`/sessions/${input.sessionId}`);
  if (aliasesSaved > 0) {
    revalidatePath("/players");
  }

  if (summary.alreadyApplied) {
    return {
      success: "This roster confirmation was already applied — no duplicate charges created.",
      summary,
    };
  }
  if (
    summary.registrationsChanged === 0 &&
    summary.chargesCreated === 0 &&
    summary.chargesReversed === 0
  ) {
    return {
      success: "Roster matches the current session — no financial changes made.",
      summary,
    };
  }

  return {
    success: `Roster confirmed: ${summary.confirmedCount} confirmed, ${summary.chargesCreated} charge(s) added, ${summary.chargesReversed} charge(s) reversed.`,
    summary,
  };
}

export type CorrectRegistrationInput = {
  sessionId: string;
  playerId: string;
  status: RegistrationStatus;
  reason: string;
  operationId: string;
  waitlistPosition?: number | null;
};

export type CorrectRegistrationResult = {
  error?: string;
  success?: string;
  // Passed through from the RPC's verified response (UI decision 5a); absent
  // on errors and on an idempotent replay.
  changed?: boolean;
  chargeEffectCents?: number;
};

export async function correctRegistrationAction(
  input: CorrectRegistrationInput,
): Promise<CorrectRegistrationResult> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  if (!UUID_RE.test(input.sessionId)) {
    return { error: "Invalid session." };
  }
  if (!UUID_RE.test(input.playerId)) {
    return { error: "Invalid player." };
  }
  if (!UUID_RE.test(input.operationId)) {
    return { error: "Invalid operation ID." };
  }
  if (!VALID_STATUSES.has(input.status)) {
    return { error: "Invalid registration status." };
  }

  const reason = cleanText(input.reason ?? "");
  if (reason.length < 3 || reason.length > 500) {
    return { error: "Enter a reason (3 to 500 characters)." };
  }

  let waitlistPosition: number | null = null;
  if (
    input.status === "waitlisted" &&
    input.waitlistPosition !== undefined &&
    input.waitlistPosition !== null
  ) {
    if (
      !Number.isInteger(input.waitlistPosition) ||
      input.waitlistPosition < 1 ||
      input.waitlistPosition > 500
    ) {
      return { error: "Waiting-list position must be 1 to 500." };
    }
    waitlistPosition = input.waitlistPosition;
  }

  const { data, error } = await gate.supabase.schema("tfh_admin").rpc("correct_registration", {
    p_session_id: input.sessionId,
    p_player_id: input.playerId,
    p_status: input.status,
    p_reason: reason,
    p_operation_id: input.operationId,
    p_waitlist_position: waitlistPosition,
  });

  if (error) {
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    if (error.code === "22023") {
      return { error: error.message || "Invalid correction request." };
    }
    if (error.code === "23505") {
      return { error: "This operation ID was already used." };
    }
    return { error: "Could not apply correction." };
  }

  revalidatePath("/");
  revalidatePath(`/sessions/${input.sessionId}`);

  const obj = (data ?? {}) as Record<string, unknown>;
  if (obj.already_applied === true) {
    return { success: "Correction was already applied." };
  }

  return {
    success: "Registration updated.",
    changed: obj.changed === true,
    chargeEffectCents: Number(obj.charge_effect_cents ?? 0),
  };
}

export type CreatePlayerInlineResult = {
  error?: string;
  player?: DirectoryPlayer;
};

export async function createPlayerInlineAction(
  displayNameRaw: string,
  sessionId: string,
): Promise<CreatePlayerInlineResult> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const displayName = cleanText(displayNameRaw ?? "");
  if (displayName.length < 1 || displayName.length > 120) {
    return { error: "Display name must be 1 to 120 characters." };
  }

  const { data, error } = await gate.supabase.schema("tfh_admin").rpc("create_player", {
    p_display_name: displayName,
  });

  const row = (Array.isArray(data) ? data[0] : data) as {
    id?: string;
    display_name?: string;
    normalized_name?: string;
    active?: boolean;
  } | null;

  if (error || !row?.id || !row.display_name || !row.normalized_name) {
    if (error?.code === "23505") {
      return { error: "A player with that name already exists." };
    }
    if (error?.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not create player." };
  }

  revalidatePath("/players");
  if (UUID_RE.test(sessionId)) {
    revalidatePath(`/sessions/${sessionId}`);
  }

  return {
    player: {
      id: row.id,
      displayName: row.display_name,
      normalizedName: row.normalized_name,
      active: row.active !== false,
    },
  };
}
