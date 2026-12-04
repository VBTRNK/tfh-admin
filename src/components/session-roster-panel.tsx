"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { correctRegistrationAction } from "@/app/actions/roster";
import { formatEuros } from "@/lib/format";
import type { ExistingRegistration, RegistrationStatus } from "@/lib/roster/diff";
import type { DirectoryPlayer } from "@/lib/roster/parser";

type Props = {
  sessionId: string;
  sessionStatus: "draft" | "confirmed" | "cancelled";
  sessionFeeCents: number;
  registrations: ExistingRegistration[];
  players: DirectoryPlayer[];
};

function makeOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

export function SessionRosterPanel({
  sessionId,
  sessionStatus,
  sessionFeeCents,
  registrations,
  players,
}: Props) {
  const router = useRouter();
  const [activeEdit, setActiveEdit] = useState<{
    playerId: string;
    playerName: string;
    targetStatus: RegistrationStatus;
    hasActiveCharge: boolean;
    activeChargeCents: number;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [opId, setOpId] = useState<string>(() => makeOperationId());
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Add late player state.
  const [latePlayerId, setLatePlayerId] = useState("");
  const [lateStatus, setLateStatus] = useState<"confirmed" | "waitlisted">("confirmed");
  const [lateReason, setLateReason] = useState("");
  const [lateOpId, setLateOpId] = useState<string>(() => makeOperationId());

  const confirmed = useMemo(
    () =>
      registrations
        .filter((r) => r.status === "confirmed")
        .sort((a, b) => a.playerDisplayName.localeCompare(b.playerDisplayName)),
    [registrations],
  );
  const waitlisted = useMemo(
    () =>
      registrations
        .filter((r) => r.status === "waitlisted")
        .sort(
          (a, b) =>
            (a.waitlistPosition ?? 999) - (b.waitlistPosition ?? 999) ||
            a.playerDisplayName.localeCompare(b.playerDisplayName),
        ),
    [registrations],
  );
  const withdrawn = useMemo(
    () =>
      registrations
        .filter((r) => r.status === "withdrawn")
        .sort((a, b) => a.playerDisplayName.localeCompare(b.playerDisplayName)),
    [registrations],
  );

  const registeredPlayerIds = useMemo(
    () => new Set(registrations.map((r) => r.playerId)),
    [registrations],
  );

  const unregisteredPlayers = useMemo(
    () =>
      players
        .filter((p) => !registeredPlayerIds.has(p.id))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [players, registeredPlayerIds],
  );

  function openCorrection(reg: ExistingRegistration, targetStatus: RegistrationStatus) {
    setError(null);
    setSuccess(null);
    setReason("");
    setOpId(makeOperationId());
    setActiveEdit({
      playerId: reg.playerId,
      playerName: reg.playerDisplayName,
      targetStatus,
      hasActiveCharge: reg.hasActiveCharge,
      activeChargeCents: reg.activeChargeCents,
    });
  }

  function submitCorrection() {
    if (!activeEdit) return;
    setError(null);
    setSuccess(null);

    startTransition(async () => {
      const result = await correctRegistrationAction({
        sessionId,
        playerId: activeEdit.playerId,
        status: activeEdit.targetStatus,
        reason,
        operationId: opId,
      });

      if (result.error) {
        setError(result.error);
        return;
      }

      setSuccess(result.success ?? "Registration updated.");
      setActiveEdit(null);
      setReason("");
      setOpId(makeOperationId());
      router.refresh();
    });
  }

  function submitLatePlayer(e: React.FormEvent) {
    e.preventDefault();
    if (!latePlayerId) return;
    setError(null);
    setSuccess(null);

    startTransition(async () => {
      const result = await correctRegistrationAction({
        sessionId,
        playerId: latePlayerId,
        status: lateStatus,
        reason: lateReason,
        operationId: lateOpId,
        // Let the database RPC assign the next position atomically after all existing reserves.
        waitlistPosition: null,
      });

      if (result.error) {
        setError(result.error);
        return;
      }

      setSuccess(result.success ?? "Player added to session.");
      setLatePlayerId("");
      setLateReason("");
      setLateOpId(makeOperationId());
      router.refresh();
    });
  }

  return (
    <section className="card stack">
      <h2>Current roster</h2>

      {success ? (
        <p role="status" className="msg-success">
          {success}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="msg-error">
          {error}
        </p>
      ) : null}

      {activeEdit ? (
        <div className="card stack banner-warning">
          <h3>
            {activeEdit.targetStatus === "withdrawn"
              ? `Withdraw ${activeEdit.playerName}`
              : activeEdit.targetStatus === "confirmed"
                ? `Confirm ${activeEdit.playerName}`
                : `Move ${activeEdit.playerName} to waitlist`}
          </h3>
          <p>
            {activeEdit.targetStatus === "confirmed" && !activeEdit.hasActiveCharge
              ? `This adds a ${formatEuros(sessionFeeCents)} charge for ${activeEdit.playerName}.`
              : activeEdit.targetStatus !== "confirmed" && activeEdit.hasActiveCharge
                ? `This reverses the ${formatEuros(activeEdit.activeChargeCents)} charge with your actor ID and reason.`
                : "No charge change."}
          </p>
          <div className="field field-full">
            <label htmlFor="correction-reason">Correction reason (required)</label>
            <input
              id="correction-reason"
              type="text"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setOpId(makeOperationId());
              }}
              placeholder="For example: No-show removed / Promoted after agreement"
              minLength={3}
              maxLength={500}
              disabled={isPending}
            />
          </div>
          <div className="action-row">
            <button
              type="button"
              className="button-primary"
              onClick={submitCorrection}
              disabled={isPending || reason.trim().length < 3}
            >
              {isPending ? "Saving..." : "Apply correction"}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => setActiveEdit(null)}
              disabled={isPending}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {registrations.length === 0 ? (
        <p className="muted">No registrations yet. Paste a Signal roster above to begin.</p>
      ) : (
        <div className="stack">
          <div className="stack">
            <h3>Confirmed ({confirmed.length})</h3>
            {confirmed.length === 0 ? (
              <p className="muted">None confirmed.</p>
            ) : (
              <ul className="roster-line-list">
                {confirmed.map((reg) => (
                  <li key={reg.id} className="roster-line-card">
                    <div className="session-main">
                      <strong>{reg.playerDisplayName}</strong>
                      <span className="badge badge-ok">Confirmed</span>
                      <span className="badge">
                        {reg.hasActiveCharge
                          ? `Charged ${formatEuros(reg.activeChargeCents)}`
                          : "No charge"}
                      </span>
                    </div>
                    {sessionStatus === "confirmed" ? (
                      <div className="action-row">
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openCorrection(reg, "withdrawn")}
                          disabled={isPending}
                        >
                          Withdraw
                        </button>
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openCorrection(reg, "waitlisted")}
                          disabled={isPending}
                        >
                          Move to waitlist
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="stack">
            <h3>Waitlisted — no charge ({waitlisted.length})</h3>
            {waitlisted.length === 0 ? (
              <p className="muted">No waitlisted players.</p>
            ) : (
              <ul className="roster-line-list">
                {waitlisted.map((reg) => (
                  <li key={reg.id} className="roster-line-card">
                    <div className="session-main">
                      <strong>
                        {reg.waitlistPosition !== null ? `R${reg.waitlistPosition}. ` : ""}
                        {reg.playerDisplayName}
                      </strong>
                      <span className="badge">Waitlisted</span>
                      <span className="badge">€0.00</span>
                    </div>
                    {sessionStatus === "confirmed" ? (
                      <div className="action-row">
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openCorrection(reg, "confirmed")}
                          disabled={isPending}
                        >
                          Promote to confirmed
                        </button>
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openCorrection(reg, "withdrawn")}
                          disabled={isPending}
                        >
                          Withdraw
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {withdrawn.length > 0 ? (
            <div className="stack">
              <h3>Withdrawn ({withdrawn.length})</h3>
              <ul className="roster-line-list">
                {withdrawn.map((reg) => (
                  <li key={reg.id} className="roster-line-card">
                    <div className="session-main">
                      <strong>{reg.playerDisplayName}</strong>
                      <span className="badge">Withdrawn</span>
                      <span className="badge">€0.00</span>
                    </div>
                    {sessionStatus === "confirmed" ? (
                      <div className="action-row">
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openCorrection(reg, "confirmed")}
                          disabled={isPending}
                        >
                          Reconfirm
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      {sessionStatus === "confirmed" && unregisteredPlayers.length > 0 ? (
        <form onSubmit={submitLatePlayer} className="stack resolve-box">
          <h3>Add late player</h3>
          <div className="form-row">
            <div className="field field-grow">
              <label htmlFor="late-player-select">Player</label>
              <select
                id="late-player-select"
                value={latePlayerId}
                onChange={(e) => {
                  setLatePlayerId(e.target.value);
                  setLateOpId(makeOperationId());
                }}
                disabled={isPending}
              >
                <option value="">Select player...</option>
                {unregisteredPlayers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="late-player-status">Status</label>
              <select
                id="late-player-status"
                value={lateStatus}
                onChange={(e) => {
                  setLateStatus(e.target.value as "confirmed" | "waitlisted");
                  setLateOpId(makeOperationId());
                }}
                disabled={isPending}
              >
                <option value="confirmed">Confirmed (+{formatEuros(sessionFeeCents)})</option>
                <option value="waitlisted">Waitlisted (€0.00)</option>
              </select>
            </div>
            <div className="field field-full">
              <label htmlFor="late-player-reason">Reason for late addition (required)</label>
              <input
                id="late-player-reason"
                type="text"
                value={lateReason}
                onChange={(e) => {
                  setLateReason(e.target.value);
                  setLateOpId(makeOperationId());
                }}
                placeholder="For example: Joined late on pitch"
                minLength={3}
                maxLength={500}
                disabled={isPending}
              />
            </div>
          </div>
          <button
            type="submit"
            className="button-secondary"
            disabled={isPending || !latePlayerId || lateReason.trim().length < 3}
          >
            {isPending ? "Adding..." : "Add player to session"}
          </button>
        </form>
      ) : null}
    </section>
  );
}
