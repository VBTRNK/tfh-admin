"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { correctRegistrationAction, type CorrectRegistrationResult } from "@/app/actions/roster";
import { formatCharged, formatEuros } from "@/lib/format";
import type { ExistingRegistration, RegistrationStatus } from "@/lib/roster/diff";
import type { DirectoryPlayer } from "@/lib/roster/parser";

type Group = "confirmed" | "waitlisted" | "withdrawn";

type Props = {
  sessionId: string;
  sessionStatus: "draft" | "confirmed" | "cancelled";
  sessionFeeCents: number;
  registrations: ExistingRegistration[];
  players: DirectoryPlayer[];
  /** Changes when a new roster preview starts; clears the last correction result. */
  resetKey: number;
  onCorrection: () => void;
};

type Editing = {
  playerId: string;
  playerName: string;
  group: Group;
  index: number;
  hasActiveCharge: boolean;
  activeChargeCents: number;
};

type ResultLine = {
  playerId: string;
  group: Group;
  index: number;
  text: string;
};

const CHOICES: Record<Group, { status: RegistrationStatus; label: string }[]> = {
  confirmed: [
    { status: "withdrawn", label: "Withdraw" },
    { status: "waitlisted", label: "Move to waitlist" },
  ],
  waitlisted: [
    { status: "confirmed", label: "Promote to confirmed" },
    { status: "withdrawn", label: "Withdraw" },
  ],
  withdrawn: [{ status: "confirmed", label: "Reconfirm" }],
};

function makeOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

function statusPhrase(name: string, status: RegistrationStatus, isNew: boolean): string {
  if (isNew)
    return status === "waitlisted" ? `${name} added to waitlist` : `${name} added as confirmed`;
  if (status === "withdrawn") return `${name} withdrawn`;
  if (status === "waitlisted") return `${name} moved to waitlist`;
  return `${name} confirmed`;
}

// The result line states only what the server confirmed (UI decision 5a).
export function describeCorrectionResult(
  name: string,
  status: RegistrationStatus,
  result: CorrectRegistrationResult,
  isNew = false,
): string {
  if (result.changed === undefined || result.chargeEffectCents === undefined) {
    return "Already applied; nothing changed.";
  }
  const effect = result.chargeEffectCents;
  if (!result.changed && effect === 0) {
    const state =
      status === "withdrawn"
        ? "withdrawn"
        : status === "waitlisted"
          ? "on the waitlist"
          : "confirmed";
    return `${name} was already ${state}; nothing changed.`;
  }
  const money =
    effect > 0
      ? formatCharged(effect)
      : effect < 0
        ? `${formatEuros(Math.abs(effect))} charge reversed`
        : "no charge change";
  return `${statusPhrase(name, status, isNew)} · ${money}`;
}

function consequence(
  editing: Editing,
  target: RegistrationStatus,
  sessionFeeCents: number,
): string {
  if (target === "confirmed" && !editing.hasActiveCharge) {
    return `${editing.playerName} will be charged ${formatEuros(sessionFeeCents)}.`;
  }
  if (target !== "confirmed" && editing.hasActiveCharge) {
    return `${editing.playerName}'s ${formatEuros(editing.activeChargeCents)} charge will be reversed.`;
  }
  return "No charge change.";
}

export function SessionRosterPanel({
  sessionId,
  sessionStatus,
  sessionFeeCents,
  registrations,
  players,
  resetKey,
  onCorrection,
}: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [choice, setChoice] = useState<RegistrationStatus | null>(null);
  const [reason, setReason] = useState("");
  const [opId, setOpId] = useState<string>(() => makeOperationId());
  const [editorError, setEditorError] = useState<string | null>(null);
  const [result, setResult] = useState<ResultLine | null>(null);
  const [seenResetKey, setSeenResetKey] = useState(resetKey);
  const [isPending, startTransition] = useTransition();

  const editorRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLLIElement>(null);
  const returnFocusTo = useRef<string | null>(null);

  // Add late player state; its messages stay beside its own form.
  const [latePlayerId, setLatePlayerId] = useState("");
  const [lateStatus, setLateStatus] = useState<"confirmed" | "waitlisted">("confirmed");
  const [lateReason, setLateReason] = useState("");
  const [lateOpId, setLateOpId] = useState<string>(() => makeOperationId());
  const [lateError, setLateError] = useState<string | null>(null);
  const [lateSuccess, setLateSuccess] = useState<string | null>(null);

  // A new preview elsewhere on the page clears the last result line.
  if (seenResetKey !== resetKey) {
    setSeenResetKey(resetKey);
    setResult(null);
  }

  const groups = useMemo(() => {
    const byName = (a: ExistingRegistration, b: ExistingRegistration) =>
      a.playerDisplayName.localeCompare(b.playerDisplayName);
    return {
      confirmed: registrations.filter((r) => r.status === "confirmed").sort(byName),
      waitlisted: registrations
        .filter((r) => r.status === "waitlisted")
        .sort((a, b) => (a.waitlistPosition ?? 999) - (b.waitlistPosition ?? 999) || byName(a, b)),
      withdrawn: registrations.filter((r) => r.status === "withdrawn").sort(byName),
    } satisfies Record<Group, ExistingRegistration[]>;
  }, [registrations]);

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

  // Focus the action choice when an editor opens.
  useEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    const target =
      editor?.querySelector<HTMLInputElement>("input[type=radio]:checked") ??
      editor?.querySelector<HTMLInputElement>("input[type=radio]");
    target?.focus();
    editor?.scrollIntoView({ block: "nearest" });
  }, [editing]);

  // Move focus to the result line after Apply, or back to the row after Cancel.
  useEffect(() => {
    if (result) {
      resultRef.current?.focus();
      resultRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [result]);

  useEffect(() => {
    if (!editing && returnFocusTo.current) {
      document.getElementById(returnFocusTo.current)?.focus();
      returnFocusTo.current = null;
    }
  }, [editing]);

  function openEditor(reg: ExistingRegistration, group: Group, index: number) {
    onCorrection();
    const options = CHOICES[group];
    setResult(null);
    setEditorError(null);
    setReason("");
    setChoice(options.length === 1 ? options[0].status : null);
    setOpId(makeOperationId());
    setEditing({
      playerId: reg.playerId,
      playerName: reg.playerDisplayName,
      group,
      index,
      hasActiveCharge: reg.hasActiveCharge,
      activeChargeCents: reg.activeChargeCents,
    });
  }

  function cancelEditor() {
    if (!editing) return;
    returnFocusTo.current = `change-${editing.playerId}`;
    setEditing(null);
    setEditorError(null);
  }

  function submitCorrection() {
    if (!editing || !choice) return;
    const current = editing;
    const target = choice;
    setEditorError(null);

    startTransition(async () => {
      const res = await correctRegistrationAction({
        sessionId,
        playerId: current.playerId,
        status: target,
        reason,
        operationId: opId,
      });

      if (res.error) {
        setEditorError(res.error);
        return;
      }

      setResult({
        playerId: current.playerId,
        group: current.group,
        index: current.index,
        text: describeCorrectionResult(current.playerName, target, res),
      });
      setEditing(null);
      setReason("");
      setChoice(null);
      setOpId(makeOperationId());
      router.refresh();
    });
  }

  function submitLatePlayer(e: React.FormEvent) {
    e.preventDefault();
    if (!latePlayerId) return;
    const name = unregisteredPlayers.find((p) => p.id === latePlayerId)?.displayName ?? "Player";
    const status = lateStatus;
    setLateError(null);
    setLateSuccess(null);

    startTransition(async () => {
      const res = await correctRegistrationAction({
        sessionId,
        playerId: latePlayerId,
        status,
        reason: lateReason,
        operationId: lateOpId,
        // Let the database RPC assign the next position atomically after all existing reserves.
        waitlistPosition: null,
      });

      if (res.error) {
        setLateError(res.error);
        return;
      }

      setLateSuccess(describeCorrectionResult(name, status, res, true));
      setLatePlayerId("");
      setLateReason("");
      setLateOpId(makeOperationId());
      router.refresh();
    });
  }

  const canCorrect = sessionStatus === "confirmed";

  function renderEditor(current: Editing) {
    const options = CHOICES[current.group];
    return (
      <div
        className="row-editor"
        ref={editorRef}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            cancelEditor();
          }
        }}
      >
        <fieldset className="choice">
          <legend>Change {current.playerName}</legend>
          {options.map((option) => (
            <label key={option.status} className="radio-row">
              <input
                type="radio"
                name={`correction-${current.playerId}`}
                value={option.status}
                checked={choice === option.status}
                onChange={() => {
                  setChoice(option.status);
                  setOpId(makeOperationId());
                }}
                disabled={isPending}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        {choice ? (
          <p>{consequence(current, choice, sessionFeeCents)} Your reason is kept in the history.</p>
        ) : null}
        <div className="field">
          <label htmlFor="correction-reason">Correction reason (required)</label>
          <input
            id="correction-reason"
            type="text"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setOpId(makeOperationId());
            }}
            placeholder="For example: No-show"
            minLength={3}
            maxLength={500}
            disabled={isPending}
          />
        </div>
        {editorError ? (
          <p role="alert" className="msg-error">
            {editorError}
          </p>
        ) : null}
        <div className="action-row">
          <button
            type="button"
            className="button-primary"
            onClick={submitCorrection}
            disabled={isPending || !choice || reason.trim().length < 3}
          >
            {isPending ? "Saving..." : "Apply correction"}
          </button>
          <button
            type="button"
            className="button-secondary"
            onClick={cancelEditor}
            disabled={isPending}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  function renderGroup(group: Group, regs: ExistingRegistration[]) {
    const items: React.ReactNode[] = [];
    const resultHere = result && result.group === group ? result : null;
    const resultLine = resultHere ? (
      <li
        key={`result-${resultHere.playerId}`}
        className="row"
        ref={resultRef}
        tabIndex={-1}
        role="status"
      >
        <span className="row-result">{resultHere.text}</span>
      </li>
    ) : null;

    let placed = false;
    regs.forEach((reg, index) => {
      if (resultLine && !placed && index === resultHere?.index) {
        items.push(resultLine);
        placed = true;
      }
      // The result line replaces the corrected row in place until the refresh moves it.
      if (resultHere && reg.playerId === resultHere.playerId) return;
      const isEditing = editing?.playerId === reg.playerId;
      const exception =
        group === "confirmed" && !reg.hasActiveCharge
          ? "no charge"
          : group === "confirmed" && reg.activeChargeCents !== sessionFeeCents
            ? formatCharged(reg.activeChargeCents)
            : null;
      items.push(
        <li key={reg.id} className="row">
          <span className="row-main">
            <span className="row-name">
              {group === "waitlisted" && reg.waitlistPosition !== null
                ? `R${reg.waitlistPosition}. `
                : ""}
              {reg.playerDisplayName}
            </span>
            {exception ? <span className="marker marker-warn">{exception}</span> : null}
          </span>
          {canCorrect ? (
            <span className="row-action">
              <button
                type="button"
                id={`change-${reg.playerId}`}
                className="button-secondary button-compact"
                aria-label={`Change ${reg.playerDisplayName}`}
                aria-expanded={isEditing}
                onClick={() => (isEditing ? cancelEditor() : openEditor(reg, group, index))}
                disabled={isPending && !isEditing}
              >
                Change
              </button>
            </span>
          ) : null}
          {isEditing && editing ? renderEditor(editing) : null}
        </li>,
      );
    });
    if (resultLine && !placed) items.push(resultLine);
    return items;
  }

  const groupMeta: { group: Group; title: string; empty: string | null }[] = [
    { group: "confirmed", title: "Confirmed", empty: "None confirmed." },
    { group: "waitlisted", title: "Waitlisted — no charge", empty: "No waitlisted players." },
    { group: "withdrawn", title: "Withdrawn", empty: null },
  ];

  return (
    <section className="section" aria-labelledby="current-roster">
      <h2 id="current-roster">Current roster</h2>

      {registrations.length === 0 && !result ? (
        <p className="muted">No registrations yet. Paste a Signal roster above to begin.</p>
      ) : (
        groupMeta.map(({ group, title, empty }) => {
          const regs = groups[group];
          const hasResult = result?.group === group;
          if (regs.length === 0 && !hasResult && empty === null) return null;
          return (
            <div className="section" key={group}>
              <h3 id={`roster-${group}`}>
                {title} ({regs.length})
              </h3>
              {regs.length === 0 && !hasResult ? (
                <p className="muted">{empty}</p>
              ) : (
                <ul className="list" aria-labelledby={`roster-${group}`}>
                  {renderGroup(group, regs)}
                </ul>
              )}
            </div>
          );
        })
      )}

      {canCorrect && unregisteredPlayers.length > 0 ? (
        <details className="disclosure">
          <summary>Add late player</summary>
          <form onSubmit={submitLatePlayer} className="card form-stack">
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
                  <option value="confirmed">Confirmed ({formatCharged(sessionFeeCents)})</option>
                  <option value="waitlisted">Waitlisted (no charge)</option>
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
            {lateError ? (
              <p role="alert" className="msg-error">
                {lateError}
              </p>
            ) : null}
            {lateSuccess ? (
              <p role="status" className="msg-success">
                {lateSuccess}
              </p>
            ) : null}
            <button
              type="submit"
              className="button-secondary"
              disabled={isPending || !latePlayerId || lateReason.trim().length < 3}
            >
              {isPending ? "Adding..." : "Add player to session"}
            </button>
          </form>
        </details>
      ) : null}
    </section>
  );
}
