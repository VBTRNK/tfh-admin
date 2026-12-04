"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import {
  confirmRosterAction,
  createPlayerInlineAction,
  type AliasBindingInput,
  type ConfirmRosterEntryInput,
} from "@/app/actions/roster";
import { formatEuros } from "@/lib/format";
import {
  computeRosterDiff,
  type DesiredRosterEntry,
  type ExistingRegistration,
  type MissingPlayerAction,
} from "@/lib/roster/diff";
import {
  matchParsedRoster,
  normalizeRosterLabel,
  parseSignalRoster,
  type DirectoryAlias,
  type DirectoryPlayer,
  type MatchedRosterLine,
  type ParsedRoster,
} from "@/lib/roster/parser";

type LineOverride = {
  ignored?: boolean;
  playerId?: string;
  saveAsAlias?: boolean;
  section?: "confirmed" | "waitlisted";
};

type Props = {
  sessionId: string;
  sessionDate: string;
  sessionStatus: "draft" | "confirmed" | "cancelled";
  sessionFeeCents: number;
  sessionCapacity: number;
  sessionCapacityProvisional: boolean;
  rosterVersion: number;
  sessionTimezone: string;
  todayInSessionTz: string;
  initialPlayers: DirectoryPlayer[];
  initialAliases: DirectoryAlias[];
  existingRegistrations: ExistingRegistration[];
};

function makeOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

function defaultSaveAliasFor(line: MatchedRosterLine): boolean {
  // Don't default-save one-off parenthetical remarks or trailing punctuation as permanent aliases.
  if (/[()!?.,]/.test(line.lookupName)) {
    return false;
  }
  return true;
}

export function RosterImportPanel({
  sessionId,
  sessionDate,
  sessionStatus,
  sessionFeeCents,
  sessionCapacity,
  sessionCapacityProvisional,
  rosterVersion,
  sessionTimezone,
  todayInSessionTz,
  initialPlayers,
  initialAliases,
  existingRegistrations,
}: Props) {
  const router = useRouter();
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<ParsedRoster | null>(null);
  const [createdPlayers, setCreatedPlayers] = useState<DirectoryPlayer[]>([]);
  const [overrides, setOverrides] = useState<Record<number, LineOverride>>({});
  const [missingChoices, setMissingChoices] = useState<Record<string, MissingPlayerAction>>({});
  const [reason, setReason] = useState("");
  const [operationId, setOperationId] = useState<string>(() => makeOperationId());

  const [newPlayerDrafts, setNewPlayerDrafts] = useState<Record<number, string>>({});
  const [creatingLine, setCreatingLine] = useState<number | null>(null);
  const [lineError, setLineError] = useState<Record<number, string>>({});

  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmSuccess, setConfirmSuccess] = useState<string | null>(null);
  const [isConfirming, startConfirmTransition] = useTransition();

  const players = useMemo(() => {
    const map = new Map<string, DirectoryPlayer>();
    for (const p of initialPlayers) map.set(p.id, p);
    for (const p of createdPlayers) map.set(p.id, p);
    return Array.from(map.values());
  }, [initialPlayers, createdPlayers]);

  const playerById = useMemo(() => {
    const map = new Map<string, DirectoryPlayer>();
    for (const p of players) {
      map.set(p.id, p);
    }
    return map;
  }, [players]);

  const sortedPlayers = useMemo(
    () => [...players].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [players],
  );

  const matchedLines = useMemo(() => {
    if (!parsed) return [];
    return matchParsedRoster(parsed.entries, players, initialAliases);
  }, [parsed, players, initialAliases]);

  // Compute effective resolved state for each parsed line (including live duplicate detection
  // after manual picks and ignores).
  const evaluatedLines = useMemo(() => {
    const pre = matchedLines.map((line) => {
      const ov = overrides[line.lineNumber] ?? {};
      const ignored = ov.ignored === true;
      const effectiveSection: "confirmed" | "waitlisted" | "unclear" = ov.section ?? line.section;
      const effectivePlayerId = ov.playerId ?? line.matchedPlayerId;
      return { line, ov, ignored, effectiveSection, effectivePlayerId };
    });

    const activePlayerCounts = new Map<string, number>();
    const activeLabelCounts = new Map<string, number>();

    for (const item of pre) {
      if (item.ignored) continue;
      if (item.effectivePlayerId) {
        activePlayerCounts.set(
          item.effectivePlayerId,
          (activePlayerCounts.get(item.effectivePlayerId) ?? 0) + 1,
        );
      } else {
        activeLabelCounts.set(
          item.line.normalizedName,
          (activeLabelCounts.get(item.line.normalizedName) ?? 0) + 1,
        );
      }
    }

    return pre.map((item) => {
      if (item.ignored) {
        return {
          ...item,
          isDuplicate: false,
          needsPlayer: false,
          needsSection: false,
          hasBlocker: false,
        };
      }
      const isDuplicate = item.effectivePlayerId
        ? (activePlayerCounts.get(item.effectivePlayerId) ?? 0) > 1
        : (activeLabelCounts.get(item.line.normalizedName) ?? 0) > 1;
      const needsPlayer = item.effectivePlayerId === null;
      const needsSection = item.effectiveSection === "unclear";
      return {
        ...item,
        isDuplicate,
        needsPlayer,
        needsSection,
        hasBlocker: isDuplicate || needsPlayer || needsSection,
      };
    });
  }, [matchedLines, overrides]);

  const desiredEntries = useMemo<DesiredRosterEntry[]>(() => {
    const result: DesiredRosterEntry[] = [];
    const seen = new Set<string>();
    let fallbackWaitlistPos = 1;

    for (const item of evaluatedLines) {
      if (item.ignored || !item.effectivePlayerId || item.effectiveSection === "unclear") {
        continue;
      }
      if (seen.has(item.effectivePlayerId)) {
        continue;
      }
      seen.add(item.effectivePlayerId);
      const player = playerById.get(item.effectivePlayerId);
      let waitlistPosition: number | null = null;
      if (item.effectiveSection === "waitlisted") {
        waitlistPosition = item.line.waitlistPosition ?? fallbackWaitlistPos;
        fallbackWaitlistPos = Math.max(fallbackWaitlistPos, waitlistPosition + 1);
      }
      result.push({
        playerId: item.effectivePlayerId,
        playerDisplayName: player?.displayName ?? item.line.lookupName,
        status: item.effectiveSection,
        waitlistPosition,
      });
    }

    return result;
  }, [evaluatedLines, playerById]);

  const diff = useMemo(() => {
    if (!parsed) return null;
    return computeRosterDiff({
      sessionStatus,
      sessionFeeCents,
      existingRegistrations,
      desiredEntries,
      missingChoices,
    });
  }, [
    parsed,
    sessionStatus,
    sessionFeeCents,
    existingRegistrations,
    desiredEntries,
    missingChoices,
  ]);

  const blockingLineCount = useMemo(
    () => evaluatedLines.filter((item) => item.hasBlocker).length,
    [evaluatedLines],
  );

  function resetOperationId() {
    setOperationId(makeOperationId());
    setConfirmError(null);
  }

  function handlePreview() {
    setConfirmError(null);
    setConfirmSuccess(null);
    setLineError({});
    const nextParsed = parseSignalRoster(rawText);
    setParsed(nextParsed);
    setOverrides({});
    setMissingChoices({});
    setNewPlayerDrafts({});
    setOperationId(makeOperationId());
  }

  function handleClear() {
    setRawText("");
    setParsed(null);
    setOverrides({});
    setMissingChoices({});
    setNewPlayerDrafts({});
    setReason("");
    setConfirmError(null);
    setConfirmSuccess(null);
    setOperationId(makeOperationId());
  }

  function updateOverride(lineNumber: number, patch: Partial<LineOverride>) {
    setOverrides((prev) => ({
      ...prev,
      [lineNumber]: {
        ...(prev[lineNumber] ?? {}),
        ...patch,
      },
    }));
    resetOperationId();
  }

  async function handleCreatePlayerInline(line: MatchedRosterLine) {
    const draftName = (newPlayerDrafts[line.lineNumber] ?? line.lookupName).trim();
    if (!draftName) {
      setLineError((prev) => ({ ...prev, [line.lineNumber]: "Enter a player display name." }));
      return;
    }

    setCreatingLine(line.lineNumber);
    setLineError((prev) => {
      const next = { ...prev };
      delete next[line.lineNumber];
      return next;
    });

    const result = await createPlayerInlineAction(draftName, sessionId);
    setCreatingLine(null);

    if (result.error || !result.player) {
      setLineError((prev) => ({
        ...prev,
        [line.lineNumber]: result.error ?? "Could not create player.",
      }));
      return;
    }

    const created = result.player;
    setCreatedPlayers((prev) => {
      if (prev.some((p) => p.id === created.id)) return prev;
      return [...prev, created];
    });

    const sameAsLookup =
      normalizeRosterLabel(created.displayName) === normalizeRosterLabel(line.lookupName);
    updateOverride(line.lineNumber, {
      playerId: created.id,
      ignored: false,
      saveAsAlias: !sameAsLookup && defaultSaveAliasFor(line),
    });
  }

  function handleConfirm() {
    if (!parsed || !diff) return;
    setConfirmError(null);
    setConfirmSuccess(null);

    const entries: ConfirmRosterEntryInput[] = [];
    for (const desired of desiredEntries) {
      entries.push({
        playerId: desired.playerId,
        status: desired.status,
        waitlistPosition: desired.waitlistPosition,
      });
    }

    for (const missing of diff.missingRows) {
      if (missing.choice === "withdraw") {
        entries.push({
          playerId: missing.playerId,
          status: "withdrawn",
          waitlistPosition: null,
        });
      } else if (missing.choice === "waitlist") {
        entries.push({
          playerId: missing.playerId,
          status: "waitlisted",
          waitlistPosition: null,
        });
      }
    }

    const aliasesToAdd: AliasBindingInput[] = [];
    for (const item of evaluatedLines) {
      if (item.ignored || !item.effectivePlayerId) continue;
      if (!item.ov.saveAsAlias) continue;
      const targetPlayer = playerById.get(item.effectivePlayerId);
      const aliasLabel = item.line.lookupName;
      if (
        targetPlayer &&
        normalizeRosterLabel(targetPlayer.displayName) === normalizeRosterLabel(aliasLabel)
      ) {
        continue;
      }
      aliasesToAdd.push({
        playerId: item.effectivePlayerId,
        alias: aliasLabel,
      });
    }

    startConfirmTransition(async () => {
      const result = await confirmRosterAction({
        sessionId,
        operationId,
        expectedRosterVersion: rosterVersion,
        entries,
        aliasesToAdd,
        reason: reason.trim() || null,
      });

      if (result.error) {
        setConfirmError(result.error);
        if (result.staleConflict) {
          // Discard the stale preview while keeping the pasted text so the admin
          // can preview again against the refreshed roster state.
          setParsed(null);
          setOverrides({});
          setMissingChoices({});
          setOperationId(makeOperationId());
          router.refresh();
        }
        return;
      }

      setConfirmSuccess(result.success ?? "Roster confirmed.");
      setParsed(null);
      setRawText("");
      setOverrides({});
      setMissingChoices({});
      setReason("");
      setOperationId(makeOperationId());
      router.refresh();
    });
  }

  const confirmedLines = evaluatedLines.filter(
    (item) => !item.ignored && item.effectiveSection === "confirmed",
  );
  const waitlistedLines = evaluatedLines.filter(
    (item) => !item.ignored && item.effectiveSection === "waitlisted",
  );
  const unclearLines = evaluatedLines.filter(
    (item) => !item.ignored && item.effectiveSection === "unclear",
  );
  const ignoredLines = evaluatedLines.filter((item) => item.ignored);

  const reasonTrimmed = reason.trim();
  const missingReason = diff?.requiresReason === true && reasonTrimmed.length < 3;
  const emptyDraftConfirm = sessionStatus === "draft" && desiredEntries.length === 0;
  const isFutureSession = sessionDate > todayInSessionTz;
  const canConfirm =
    !isFutureSession &&
    sessionStatus !== "cancelled" &&
    parsed !== null &&
    diff !== null &&
    blockingLineCount === 0 &&
    diff.unresolvedMissingCount === 0 &&
    !missingReason &&
    !emptyDraftConfirm &&
    !isConfirming;

  const overCapacity = diff !== null && diff.projectedConfirmedCount > sessionCapacity;

  return (
    <section className="card stack">
      <h2>Paste Signal roster</h2>
      <p className="muted">
        {sessionStatus === "draft"
          ? "Confirm the roster after the session so charges reflect who actually played. Only the top session block is parsed; pasted text is never stored."
          : "Reimporting shows a diff against the current roster. Players missing from a new paste are never removed automatically."}
      </p>

      {isFutureSession ? (
        <div role="status" className="banner-warning">
          <strong>Future session ({sessionDate}):</strong> you can paste and preview players for
          planning, but confirming and posting charges is only available on or after the session
          date (today is {todayInSessionTz} in {sessionTimezone}).
        </div>
      ) : null}

      <div className="field field-full">
        <label htmlFor="signal-roster-paste">Signal roster text</label>
        <textarea
          id="signal-roster-paste"
          name="signal_roster_paste"
          rows={8}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="Paste the Signal message here..."
          disabled={isConfirming || sessionStatus === "cancelled"}
        />
      </div>

      <div className="action-row">
        <button
          type="button"
          className="button-primary"
          onClick={handlePreview}
          disabled={!rawText.trim() || isConfirming || sessionStatus === "cancelled"}
        >
          Preview roster
        </button>
        {parsed || rawText ? (
          <button
            type="button"
            className="button-secondary"
            onClick={handleClear}
            disabled={isConfirming}
          >
            Clear
          </button>
        ) : null}
      </div>

      {confirmSuccess ? (
        <p role="status" className="msg-success">
          {confirmSuccess}
        </p>
      ) : null}

      {confirmError ? (
        <p role="alert" className="msg-error">
          {confirmError}
        </p>
      ) : null}

      {parsed && diff ? (
        <div className="stack preview-box">
          <h3>Roster preview</h3>

          <div className="session-meta">
            <span className="badge">Confirmed: {diff.projectedConfirmedCount}</span>
            <span className="badge">Waitlisted: {diff.projectedWaitlistedCount}</span>
            <span className="badge">
              Needs attention: {blockingLineCount + diff.unresolvedMissingCount}
            </span>
          </div>

          {parsed.detectedHeader ? (
            <p className="muted">
              Parsed top block: <strong>{parsed.detectedHeader}</strong>
              {parsed.ignoredSecondSessionHeader
                ? ` · Ignored second session (${parsed.ignoredSecondSessionHeader}) and footer.`
                : ""}
            </p>
          ) : null}

          {parsed.detectedDate && parsed.detectedDate !== sessionDate ? (
            <div role="status" className="banner-warning">
              <strong>Date mismatch warning:</strong> the pasted post is headed{" "}
              <code>{parsed.detectedDate}</code>, while this session is <code>{sessionDate}</code>.
              Check that you opened the right session before confirming.
            </div>
          ) : null}

          {overCapacity ? (
            <div role="status" className="banner-warning">
              <strong>Capacity warning:</strong> {diff.projectedConfirmedCount} confirmed players
              exceeds the {sessionCapacityProvisional ? "provisional " : ""}capacity of{" "}
              {sessionCapacity}. Warnings never block confirmation.
            </div>
          ) : null}

          {parsed.entries.length === 0 ? (
            <p role="alert" className="msg-error">
              No player lines were found in the pasted text.
            </p>
          ) : null}

          {unclearLines.length > 0 ? (
            <div className="stack">
              <h4>Needs classification ({unclearLines.length})</h4>
              <ul className="roster-line-list">
                {unclearLines.map((item) => (
                  <RosterPreviewLineItem
                    key={item.line.lineNumber}
                    item={item}
                    sortedPlayers={sortedPlayers}
                    playerById={playerById}
                    newPlayerDraft={newPlayerDrafts[item.line.lineNumber] ?? item.line.lookupName}
                    onNewPlayerDraftChange={(val) =>
                      setNewPlayerDrafts((prev) => ({ ...prev, [item.line.lineNumber]: val }))
                    }
                    onCreatePlayer={() => handleCreatePlayerInline(item.line)}
                    creating={creatingLine === item.line.lineNumber}
                    error={lineError[item.line.lineNumber] ?? null}
                    onUpdate={(patch) => updateOverride(item.line.lineNumber, patch)}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          <div className="stack">
            <h4>Confirmed ({confirmedLines.length})</h4>
            {confirmedLines.length === 0 ? (
              <p className="muted">No confirmed lines.</p>
            ) : (
              <ul className="roster-line-list">
                {confirmedLines.map((item) => (
                  <RosterPreviewLineItem
                    key={item.line.lineNumber}
                    item={item}
                    sortedPlayers={sortedPlayers}
                    playerById={playerById}
                    newPlayerDraft={newPlayerDrafts[item.line.lineNumber] ?? item.line.lookupName}
                    onNewPlayerDraftChange={(val) =>
                      setNewPlayerDrafts((prev) => ({ ...prev, [item.line.lineNumber]: val }))
                    }
                    onCreatePlayer={() => handleCreatePlayerInline(item.line)}
                    creating={creatingLine === item.line.lineNumber}
                    error={lineError[item.line.lineNumber] ?? null}
                    onUpdate={(patch) => updateOverride(item.line.lineNumber, patch)}
                  />
                ))}
              </ul>
            )}
          </div>

          <div className="stack">
            <h4>Waitlisted — no charge ({waitlistedLines.length})</h4>
            {waitlistedLines.length === 0 ? (
              <p className="muted">No waitlisted lines.</p>
            ) : (
              <ul className="roster-line-list">
                {waitlistedLines.map((item) => (
                  <RosterPreviewLineItem
                    key={item.line.lineNumber}
                    item={item}
                    sortedPlayers={sortedPlayers}
                    playerById={playerById}
                    newPlayerDraft={newPlayerDrafts[item.line.lineNumber] ?? item.line.lookupName}
                    onNewPlayerDraftChange={(val) =>
                      setNewPlayerDrafts((prev) => ({ ...prev, [item.line.lineNumber]: val }))
                    }
                    onCreatePlayer={() => handleCreatePlayerInline(item.line)}
                    creating={creatingLine === item.line.lineNumber}
                    error={lineError[item.line.lineNumber] ?? null}
                    onUpdate={(patch) => updateOverride(item.line.lineNumber, patch)}
                  />
                ))}
              </ul>
            )}
          </div>

          {ignoredLines.length > 0 ? (
            <div className="stack">
              <h4>Ignored lines ({ignoredLines.length})</h4>
              <ul className="roster-line-list">
                {ignoredLines.map((item) => (
                  <li key={item.line.lineNumber} className="roster-line-card muted">
                    <div className="session-main">
                      <span>
                        {item.line.slotLabel ? `${item.line.slotLabel} ` : ""}
                        {item.line.rawName}
                      </span>
                      <button
                        type="button"
                        className="button-link"
                        onClick={() => updateOverride(item.line.lineNumber, { ignored: false })}
                      >
                        Restore
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {diff.missingRows.length > 0 ? (
            <div className="stack banner-warning">
              <h4>Missing from paste ({diff.missingRows.length}) — choose an action</h4>
              <p>
                These players are currently on this session but absent from the pasted list. They
                will not be removed unless you choose Withdraw or Move to waitlisted.
              </p>
              <ul className="roster-line-list">
                {diff.missingRows.map((missing) => (
                  <li key={missing.playerId} className="roster-line-card">
                    <div className="session-main">
                      <strong>{missing.playerDisplayName}</strong>
                      <span className="badge">Currently {missing.currentStatus}</span>
                      {missing.hasActiveCharge ? (
                        <span className="badge">
                          Charged {formatEuros(missing.activeChargeCents)}
                        </span>
                      ) : null}
                    </div>
                    <div className="field field-full">
                      <label htmlFor={`missing-${missing.playerId}`}>
                        Action for {missing.playerDisplayName}
                      </label>
                      <select
                        id={`missing-${missing.playerId}`}
                        value={missing.choice ?? ""}
                        onChange={(e) => {
                          const value = e.target.value as MissingPlayerAction | "";
                          setMissingChoices((prev) => {
                            const next = { ...prev };
                            if (value === "") {
                              delete next[missing.playerId];
                            } else {
                              next[missing.playerId] = value;
                            }
                            return next;
                          });
                          resetOperationId();
                        }}
                      >
                        <option value="">Choose action...</option>
                        <option value="keep">Keep as {missing.currentStatus}</option>
                        <option value="withdraw">Withdraw</option>
                        {missing.currentStatus === "confirmed" ? (
                          <option value="waitlist">Move to waitlisted</option>
                        ) : null}
                      </select>
                      {missing.choice === "keep" ? (
                        <p className="muted">
                          Selected: Keep as {missing.currentStatus} — no charge change.
                        </p>
                      ) : missing.choice === "withdraw" ? (
                        <p className="muted">
                          Selected: Withdraw
                          {missing.hasActiveCharge
                            ? ` — reverses ${formatEuros(missing.activeChargeCents)} charge.`
                            : " — no charge change."}
                        </p>
                      ) : missing.choice === "waitlist" ? (
                        <p className="muted">
                          Selected: Move to waitlisted
                          {missing.hasActiveCharge
                            ? ` — reverses ${formatEuros(missing.activeChargeCents)} charge.`
                            : " — no charge change."}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="card stack charge-summary">
            <h4>Charge effect before confirmation</h4>
            {diff.changedCount === 0 && sessionStatus === "confirmed" ? (
              <p className="muted">
                No changes detected — confirming will have zero financial effect.
              </p>
            ) : (
              <dl className="meta-list">
                <div>
                  <dt>New charges</dt>
                  <dd>
                    {diff.newChargesCount} × {formatEuros(sessionFeeCents)} ={" "}
                    {formatEuros(diff.newChargesCents)}
                  </dd>
                </div>
                <div>
                  <dt>Reversals</dt>
                  <dd>
                    {diff.reversalsCount} ({formatEuros(-diff.reversalsCents)})
                  </dd>
                </div>
                <div>
                  <dt>Waitlisted</dt>
                  <dd>{diff.projectedWaitlistedCount} (no charge)</dd>
                </div>
                <div>
                  <dt>Session total</dt>
                  <dd>
                    <strong>{formatEuros(diff.projectedTotalChargesCents)}</strong> (
                    {diff.netChargeDeltaCents >= 0 ? "+" : ""}
                    {formatEuros(diff.netChargeDeltaCents)} change)
                  </dd>
                </div>
              </dl>
            )}

            {existingRegistrations.length > 0 && diff.rows.some((r) => r.kind !== "unchanged") ? (
              <div className="stack">
                <strong>Reviewed changes</strong>
                <ul className="diff-list">
                  {diff.rows
                    .filter((r) => r.kind !== "unchanged")
                    .map((row) => (
                      <li key={row.playerId}>
                        <span>{row.playerDisplayName}: </span>
                        <span>
                          {row.fromStatus ?? "not on roster"} → {row.toStatus}
                        </span>
                        {row.chargeDeltaCents > 0 ? (
                          <span className="badge">+{formatEuros(row.chargeDeltaCents)} charge</span>
                        ) : row.chargeDeltaCents < 0 ? (
                          <span className="badge badge-warn">
                            {formatEuros(row.chargeDeltaCents)} reversal
                          </span>
                        ) : (
                          <span className="badge">€0.00</span>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            ) : null}

            {diff.requiresReason ? (
              <div className="field field-full">
                <label htmlFor="confirm-reason">Reason for roster change (required)</label>
                <input
                  id="confirm-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    resetOperationId();
                  }}
                  placeholder="For example: Late dropout removed after session"
                  minLength={3}
                  maxLength={500}
                  required
                  disabled={isConfirming}
                />
              </div>
            ) : null}

            {blockingLineCount > 0 ? (
              <p className="msg-error">
                Resolve {blockingLineCount} line(s) marked unresolved, ambiguous, duplicate, or
                unclear before confirming.
              </p>
            ) : null}
            {diff.unresolvedMissingCount > 0 ? (
              <p className="msg-error">
                Choose an action for {diff.unresolvedMissingCount} player(s) missing from the paste.
              </p>
            ) : null}
            {missingReason ? (
              <p className="muted">Enter a reason of at least 3 characters to apply changes.</p>
            ) : null}

            <button
              type="button"
              className="button-primary"
              onClick={handleConfirm}
              disabled={!canConfirm}
            >
              {isConfirming
                ? "Confirming..."
                : sessionStatus === "draft"
                  ? `Confirm roster (${formatEuros(diff.projectedTotalChargesCents)})`
                  : "Apply roster changes"}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

type LineItemProps = {
  item: {
    line: MatchedRosterLine;
    ov: LineOverride;
    ignored: boolean;
    effectiveSection: "confirmed" | "waitlisted" | "unclear";
    effectivePlayerId: string | null;
    isDuplicate: boolean;
    needsPlayer: boolean;
    needsSection: boolean;
    hasBlocker: boolean;
  };
  sortedPlayers: DirectoryPlayer[];
  playerById: Map<string, DirectoryPlayer>;
  newPlayerDraft: string;
  onNewPlayerDraftChange: (value: string) => void;
  onCreatePlayer: () => void;
  creating: boolean;
  error: string | null;
  onUpdate: (patch: Partial<LineOverride>) => void;
};

function RosterPreviewLineItem({
  item,
  sortedPlayers,
  playerById,
  newPlayerDraft,
  onNewPlayerDraftChange,
  onCreatePlayer,
  creating,
  error,
  onUpdate,
}: LineItemProps) {
  const { line, ov, effectiveSection, effectivePlayerId, isDuplicate, needsPlayer, needsSection } =
    item;
  const resolvedPlayer = effectivePlayerId ? playerById.get(effectivePlayerId) : null;
  const isAmbiguous = line.resolution === "ambiguous" && !ov.playerId;
  const showResolutionControls = needsPlayer || isDuplicate || needsSection || Boolean(ov.playerId);

  return (
    <li
      className={`roster-line-card ${item.hasBlocker ? "roster-line-blocker" : ""}`}
      data-line-number={line.lineNumber}
    >
      <div className="session-main">
        <strong>
          {line.slotLabel ? `${line.slotLabel} ` : ""}
          {line.rawName}
        </strong>
        {line.note ? <span className="badge">{line.note}</span> : null}
        {resolvedPlayer ? (
          <span className="badge badge-ok">
            {resolvedPlayer.displayName}
            {!ov.playerId && line.matchType === "alias" ? " (alias)" : ""}
          </span>
        ) : isAmbiguous ? (
          <span className="badge badge-warn">Ambiguous</span>
        ) : (
          <span className="badge badge-warn">Unresolved</span>
        )}
        {isDuplicate ? <span className="badge badge-danger">Duplicate</span> : null}
        {needsSection ? <span className="badge badge-warn">Unclear status</span> : null}
      </div>

      {line.unclearReason && needsSection ? <p className="muted">{line.unclearReason}</p> : null}
      {isDuplicate ? (
        <p className="msg-error">Duplicate entry — ignore one copy or select a different player.</p>
      ) : null}

      <div className="action-row">
        <div className="field">
          <label htmlFor={`section-${line.lineNumber}`}>Status</label>
          <select
            id={`section-${line.lineNumber}`}
            value={effectiveSection === "unclear" ? "" : effectiveSection}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "confirmed" || v === "waitlisted") {
                onUpdate({ section: v, ignored: false });
              }
            }}
          >
            {effectiveSection === "unclear" ? <option value="">Choose status...</option> : null}
            <option value="confirmed">Confirmed</option>
            <option value="waitlisted">Waitlisted (no charge)</option>
          </select>
        </div>

        <button
          type="button"
          className="button-secondary align-end"
          onClick={() => onUpdate({ ignored: true })}
        >
          Ignore line
        </button>
      </div>

      {showResolutionControls ? (
        <div className="stack resolve-box">
          <div className="field field-full">
            <label htmlFor={`player-${line.lineNumber}`}>
              {isAmbiguous ? "Pick the right player (ambiguous match)" : "Match to existing player"}
            </label>
            <select
              id={`player-${line.lineNumber}`}
              value={effectivePlayerId ?? ""}
              onChange={(e) => {
                const picked = e.target.value;
                if (!picked) {
                  onUpdate({ playerId: undefined, saveAsAlias: false });
                } else {
                  const p = playerById.get(picked);
                  const exactName =
                    p &&
                    normalizeRosterLabel(p.displayName) === normalizeRosterLabel(line.lookupName);
                  onUpdate({
                    playerId: picked,
                    saveAsAlias: !exactName && defaultSaveAliasFor(line),
                  });
                }
              }}
            >
              <option value="">Select existing player...</option>
              {line.candidatePlayerIds.length > 1 ? (
                <optgroup label="Matching candidates">
                  {line.candidatePlayerIds.map((id) => {
                    const p = playerById.get(id);
                    if (!p) return null;
                    return (
                      <option key={`cand-${id}`} value={id}>
                        {p.displayName}
                      </option>
                    );
                  })}
                </optgroup>
              ) : null}
              <optgroup label="All players">
                {sortedPlayers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          {ov.playerId &&
          resolvedPlayer &&
          normalizeRosterLabel(resolvedPlayer.displayName) !==
            normalizeRosterLabel(line.lookupName) ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={ov.saveAsAlias === true}
                onChange={(e) => onUpdate({ saveAsAlias: e.target.checked })}
              />
              Save &ldquo;{line.lookupName}&rdquo; as alias for {resolvedPlayer.displayName}
            </label>
          ) : null}

          {needsPlayer ? (
            <div className="form-row">
              <div className="field field-grow">
                <label htmlFor={`new-player-${line.lineNumber}`}>Or create new player</label>
                <input
                  id={`new-player-${line.lineNumber}`}
                  type="text"
                  value={newPlayerDraft}
                  onChange={(e) => onNewPlayerDraftChange(e.target.value)}
                  disabled={creating}
                  maxLength={120}
                />
              </div>
              <button
                type="button"
                className="button-secondary align-end"
                onClick={onCreatePlayer}
                disabled={creating || !newPlayerDraft.trim()}
              >
                {creating ? "Creating..." : "Create player"}
              </button>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="msg-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
