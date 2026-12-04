export type RegistrationStatus = "confirmed" | "waitlisted" | "withdrawn";

export type ExistingRegistration = {
  id: string;
  playerId: string;
  playerDisplayName: string;
  status: RegistrationStatus;
  waitlistPosition: number | null;
  hasActiveCharge: boolean;
  activeChargeCents: number;
};

export type DesiredRosterEntry = {
  playerId: string;
  playerDisplayName: string;
  status: "confirmed" | "waitlisted";
  waitlistPosition: number | null;
};

export type MissingPlayerAction = "keep" | "withdraw" | "waitlist";

export type DiffRowKind = "add" | "status_change" | "unchanged" | "missing_choice";

export type RosterDiffRow = {
  playerId: string;
  playerDisplayName: string;
  kind: DiffRowKind;
  fromStatus: RegistrationStatus | null;
  toStatus: RegistrationStatus;
  waitlistPosition: number | null;
  /** Positive cents added to session expected charges, negative cents reversed, or 0. */
  chargeDeltaCents: number;
  requiresReason: boolean;
};

export type MissingRegistrationRow = {
  playerId: string;
  playerDisplayName: string;
  currentStatus: "confirmed" | "waitlisted";
  hasActiveCharge: boolean;
  activeChargeCents: number;
  choice: MissingPlayerAction | null;
};

export type RosterDiffSummary = {
  rows: RosterDiffRow[];
  missingRows: MissingRegistrationRow[];
  unresolvedMissingCount: number;
  projectedConfirmedCount: number;
  projectedWaitlistedCount: number;
  newChargesCount: number;
  newChargesCents: number;
  reversalsCount: number;
  reversalsCents: number;
  netChargeDeltaCents: number;
  projectedTotalChargesCents: number;
  changedCount: number;
  requiresReason: boolean;
};

/**
 * Computes the reviewed reimport diff and exact charge impact against the
 * session's existing registrations.
 *
 * Rules (brief §10, ADR-006):
 * - Existing confirmed or waitlisted players absent from a new paste are NEVER
 *   auto-removed; they appear in `missingRows` until the admin picks an explicit action.
 * - Reimporting an identical roster produces `changedCount = 0` and `netChargeDeltaCents = 0`.
 * - Removing/demoting a confirmed player reverses their active charge and requires a reason.
 * - Any change on an already-confirmed session requires a reason.
 */
export function computeRosterDiff({
  sessionStatus,
  sessionFeeCents,
  existingRegistrations,
  desiredEntries,
  missingChoices,
}: {
  sessionStatus: "draft" | "confirmed" | "cancelled";
  sessionFeeCents: number;
  existingRegistrations: ExistingRegistration[];
  desiredEntries: DesiredRosterEntry[];
  missingChoices: Record<string, MissingPlayerAction>;
}): RosterDiffSummary {
  const existingByPlayer = new Map<string, ExistingRegistration>();
  for (const reg of existingRegistrations) {
    existingByPlayer.set(reg.playerId, reg);
  }

  const desiredByPlayer = new Map<string, DesiredRosterEntry>();
  for (const entry of desiredEntries) {
    desiredByPlayer.set(entry.playerId, entry);
  }

  const rows: RosterDiffRow[] = [];
  const missingRows: MissingRegistrationRow[] = [];

  let newChargesCount = 0;
  let newChargesCents = 0;
  let reversalsCount = 0;
  let reversalsCents = 0;
  let changedCount = 0;
  let requiresReason = false;

  // 1. Entries present in the pasted & resolved roster.
  for (const desired of desiredEntries) {
    const existing = existingByPlayer.get(desired.playerId);
    if (!existing) {
      const chargeDelta = desired.status === "confirmed" ? sessionFeeCents : 0;
      if (chargeDelta > 0) {
        newChargesCount += 1;
        newChargesCents += chargeDelta;
      }
      changedCount += 1;
      const needsReason = sessionStatus === "confirmed";
      if (needsReason) requiresReason = true;
      rows.push({
        playerId: desired.playerId,
        playerDisplayName: desired.playerDisplayName,
        kind: "add",
        fromStatus: null,
        toStatus: desired.status,
        waitlistPosition: desired.status === "waitlisted" ? desired.waitlistPosition : null,
        chargeDeltaCents: chargeDelta,
        requiresReason: needsReason,
      });
      continue;
    }

    const statusChanged = existing.status !== desired.status;
    const waitlistPosChanged =
      desired.status === "waitlisted" &&
      desired.waitlistPosition !== null &&
      existing.waitlistPosition !== desired.waitlistPosition;

    if (!statusChanged && !waitlistPosChanged) {
      // Unchanged registration. If somehow confirmed without an active charge (draft -> confirmed), charge it.
      const chargeDelta =
        desired.status === "confirmed" && !existing.hasActiveCharge ? sessionFeeCents : 0;
      if (chargeDelta > 0) {
        newChargesCount += 1;
        newChargesCents += chargeDelta;
        changedCount += 1;
      }
      rows.push({
        playerId: desired.playerId,
        playerDisplayName: desired.playerDisplayName,
        kind: "unchanged",
        fromStatus: existing.status,
        toStatus: desired.status,
        waitlistPosition: existing.waitlistPosition,
        chargeDeltaCents: chargeDelta,
        requiresReason: false,
      });
      continue;
    }

    let chargeDelta = 0;
    if (desired.status === "confirmed" && !existing.hasActiveCharge) {
      chargeDelta = sessionFeeCents;
      newChargesCount += 1;
      newChargesCents += chargeDelta;
    } else if (
      existing.status === "confirmed" &&
      desired.status !== "confirmed" &&
      existing.hasActiveCharge
    ) {
      chargeDelta = -existing.activeChargeCents;
      reversalsCount += 1;
      reversalsCents += existing.activeChargeCents;
    }

    const needsReason =
      (existing.status === "confirmed" && desired.status !== "confirmed") ||
      sessionStatus === "confirmed";
    if (needsReason) requiresReason = true;
    changedCount += 1;

    rows.push({
      playerId: desired.playerId,
      playerDisplayName: desired.playerDisplayName,
      kind: "status_change",
      fromStatus: existing.status,
      toStatus: desired.status,
      waitlistPosition: desired.status === "waitlisted" ? desired.waitlistPosition : null,
      chargeDeltaCents: chargeDelta,
      requiresReason: needsReason,
    });
  }

  // 2. Existing confirmed or waitlisted players absent from the new paste.
  for (const existing of existingRegistrations) {
    if (desiredByPlayer.has(existing.playerId)) {
      continue;
    }
    if (existing.status === "withdrawn") {
      // Already withdrawn; stays withdrawn silently.
      continue;
    }

    const choice = missingChoices[existing.playerId] ?? null;
    missingRows.push({
      playerId: existing.playerId,
      playerDisplayName: existing.playerDisplayName,
      currentStatus: existing.status,
      hasActiveCharge: existing.hasActiveCharge,
      activeChargeCents: existing.activeChargeCents,
      choice,
    });

    if (choice === "withdraw" || choice === "waitlist") {
      const toStatus: RegistrationStatus = choice === "withdraw" ? "withdrawn" : "waitlisted";
      const statusChanged = existing.status !== toStatus;
      let chargeDelta = 0;
      if (existing.status === "confirmed" && existing.hasActiveCharge) {
        chargeDelta = -existing.activeChargeCents;
        reversalsCount += 1;
        reversalsCents += existing.activeChargeCents;
      }
      if (statusChanged) {
        changedCount += 1;
        const needsReason = existing.status === "confirmed" || sessionStatus === "confirmed";
        if (needsReason) requiresReason = true;
        rows.push({
          playerId: existing.playerId,
          playerDisplayName: existing.playerDisplayName,
          kind: "missing_choice",
          fromStatus: existing.status,
          toStatus,
          waitlistPosition: null,
          chargeDeltaCents: chargeDelta,
          requiresReason: needsReason,
        });
      }
    }
  }

  // Compute projected session totals after applying all resolved rows + kept missing rows.
  let projectedConfirmedCount = 0;
  let projectedWaitlistedCount = 0;
  let currentActiveChargesCents = 0;

  for (const reg of existingRegistrations) {
    if (reg.hasActiveCharge) {
      currentActiveChargesCents += reg.activeChargeCents;
    }
  }

  const finalStatusByPlayer = new Map<string, RegistrationStatus>();
  for (const reg of existingRegistrations) {
    finalStatusByPlayer.set(reg.playerId, reg.status);
  }
  for (const row of rows) {
    finalStatusByPlayer.set(row.playerId, row.toStatus);
  }

  for (const status of finalStatusByPlayer.values()) {
    if (status === "confirmed") projectedConfirmedCount += 1;
    if (status === "waitlisted") projectedWaitlistedCount += 1;
  }

  const netChargeDeltaCents = newChargesCents - reversalsCents;
  const projectedTotalChargesCents = currentActiveChargesCents + netChargeDeltaCents;
  const unresolvedMissingCount = missingRows.filter((row) => row.choice === null).length;

  return {
    rows,
    missingRows,
    unresolvedMissingCount,
    projectedConfirmedCount,
    projectedWaitlistedCount,
    newChargesCount,
    newChargesCents,
    reversalsCount,
    reversalsCents,
    netChargeDeltaCents,
    projectedTotalChargesCents,
    changedCount,
    requiresReason,
  };
}
