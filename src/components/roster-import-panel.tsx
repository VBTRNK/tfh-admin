"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  confirmRosterAction,
  createPlayerInlineAction,
  type AliasBindingInput,
  type ConfirmRosterEntryInput,
} from "@/app/actions/roster";
import {
  formatCharged,
  formatEuros,
  formatReversed,
  formatSessionTotal,
  formatSignedEuros,
} from "@/lib/format";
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

type EvaluatedLine = {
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
  /** Called with the server's success text after a confirmation or re-import. */
  onConfirmed: (message: string) => void;
  /** Called when a new preview starts, so other panels can clear stale results. */
  onPreview: () => void;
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

// Effective resolved state for each parsed line, including live duplicate
// detection after manual picks and ignores.
function evaluateLines(
  matchedLines: MatchedRosterLine[],
  overrides: Record<number, LineOverride>,
): EvaluatedLine[] {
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
}

// Focuses a control and keeps it, with its row when possible, clear of the
// sticky action bar, which grows tall at large text sizes (review-1 B1).
function revealAboveBar(control: HTMLElement | null, anchor?: HTMLElement | null) {
  if (!control) return;
  control.focus({ preventScroll: true });
  const bar = document.querySelector<HTMLElement>(".action-bar");
  const limit = () => (bar ? bar.getBoundingClientRect().top : window.innerHeight) - 8;
  const fits = () => {
    const r = control.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= limit();
  };
  if (anchor) {
    window.scrollBy({ top: anchor.getBoundingClientRect().top - 8 });
    if (fits()) return;
  }
  if (!fits()) {
    window.scrollBy({ top: control.getBoundingClientRect().top - window.innerHeight * 0.15 });
  }
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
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
  onConfirmed,
  onPreview,
}: Props) {
  const router = useRouter();
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<ParsedRoster | null>(null);
  const [createdPlayers, setCreatedPlayers] = useState<DirectoryPlayer[]>([]);
  const [overrides, setOverrides] = useState<Record<number, LineOverride>>({});
  const [missingChoices, setMissingChoices] = useState<Record<string, MissingPlayerAction>>({});
  const [reason, setReason] = useState("");
  const [operationId, setOperationId] = useState<string>(() => makeOperationId());

  // Lines that needed a decision when the preview opened. They stay in the
  // attention group for the rest of this preview, so nothing regroups under
  // the admin's cursor; their blocker status stays live.
  const [attentionLines, setAttentionLines] = useState<number[]>([]);
  const [openLine, setOpenLine] = useState<number | null>(null);
  const focusEditorRef = useRef<number | null>(null);
  const focusPreviewRef = useRef(false);

  const [newPlayerDrafts, setNewPlayerDrafts] = useState<Record<number, string>>({});
  const [creatingLine, setCreatingLine] = useState<number | null>(null);
  const [lineError, setLineError] = useState<Record<number, string>>({});

  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [isConfirming, startConfirmTransition] = useTransition();
  const errorRef = useRef<HTMLParagraphElement>(null);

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

  const evaluatedLines = useMemo(
    () => evaluateLines(matchedLines, overrides),
    [matchedLines, overrides],
  );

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

  // Move focus into an editor the admin just opened (never on the initial preview).
  useEffect(() => {
    const target = focusEditorRef.current;
    if (target === null || target !== openLine) return;
    focusEditorRef.current = null;
    const editor = document.getElementById(`line-editor-${target}`);
    revealAboveBar(
      editor?.querySelector<HTMLElement>("select, input, button") ?? null,
      editor?.closest("li"),
    );
  }, [openLine]);

  // After Preview roster, move focus to the preview so a keyboard or large-text
  // user sees it appear instead of a page that seems unchanged (review-1 B1).
  useEffect(() => {
    if (!parsed || !focusPreviewRef.current) return;
    focusPreviewRef.current = false;
    const heading = document.getElementById("preview-heading");
    heading?.focus({ preventScroll: true });
    if (heading) window.scrollBy({ top: heading.getBoundingClientRect().top - 8 });
  }, [parsed]);

  // Scroll padding follows the sticky bar's real height, so controls focused by
  // Tab also stay clear of it when it wraps at large text sizes.
  const hasPreview = parsed !== null;
  useEffect(() => {
    if (!hasPreview) return;
    const bar = document.querySelector<HTMLElement>(".action-bar");
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const update = () => root.style.setProperty("--action-bar-height", `${bar.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--action-bar-height");
    };
  }, [hasPreview]);

  useEffect(() => {
    if (confirmError) {
      errorRef.current?.focus();
    }
  }, [confirmError]);

  function resetOperationId() {
    setOperationId(makeOperationId());
    setConfirmError(null);
  }

  function handlePreview() {
    setConfirmError(null);
    setLineError({});
    const nextParsed = parseSignalRoster(rawText);
    const firstPass = evaluateLines(
      matchParsedRoster(nextParsed.entries, players, initialAliases),
      {},
    );
    const blockers = firstPass.filter((item) => item.hasBlocker).map((i) => i.line.lineNumber);
    setParsed(nextParsed);
    setAttentionLines(blockers);
    setOpenLine(blockers[0] ?? null);
    setOverrides({});
    setMissingChoices({});
    setNewPlayerDrafts({});
    setOperationId(makeOperationId());
    focusPreviewRef.current = true;
    onPreview();
  }

  function clearPreview() {
    setParsed(null);
    setAttentionLines([]);
    setOpenLine(null);
    setOverrides({});
    setMissingChoices({});
    setNewPlayerDrafts({});
  }

  function handleClear() {
    setRawText("");
    clearPreview();
    setReason("");
    setConfirmError(null);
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

  function toggleLine(lineNumber: number) {
    if (openLine === lineNumber) {
      setOpenLine(null);
      return;
    }
    focusEditorRef.current = lineNumber;
    setOpenLine(lineNumber);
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
          clearPreview();
          setOperationId(makeOperationId());
          router.refresh();
        }
        return;
      }

      onConfirmed(result.success ?? "Roster confirmed.");
      setRawText("");
      clearPreview();
      setReason("");
      setOperationId(makeOperationId());
      router.refresh();
    });
  }

  const attentionSet = new Set(attentionLines);
  const attentionItems = evaluatedLines.filter((item) => attentionSet.has(item.line.lineNumber));
  const otherItems = evaluatedLines.filter((item) => !attentionSet.has(item.line.lineNumber));
  const confirmedLines = otherItems.filter(
    (item) => !item.ignored && item.effectiveSection === "confirmed",
  );
  const waitlistedLines = otherItems.filter(
    (item) => !item.ignored && item.effectiveSection === "waitlisted",
  );
  const unclearLines = otherItems.filter(
    (item) => !item.ignored && item.effectiveSection === "unclear",
  );
  const ignoredLines = otherItems.filter((item) => item.ignored);
  // Display order, used to find the next line that still blocks confirmation.
  const displayOrder = [...attentionItems, ...unclearLines, ...confirmedLines, ...waitlistedLines];
  const firstBlockingLine = displayOrder.find((item) => item.hasBlocker) ?? null;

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
  // "No changes" only when nothing is pending: an open missing-player choice or
  // blocker could still change the outcome.
  const noChanges =
    diff !== null &&
    sessionStatus === "confirmed" &&
    diff.changedCount === 0 &&
    diff.unresolvedMissingCount === 0 &&
    blockingLineCount === 0;
  const firstUnresolvedMissing = diff?.missingRows.find((m) => m.choice === null) ?? null;

  function goToNextStep() {
    if (firstBlockingLine) {
      const lineNumber = firstBlockingLine.line.lineNumber;
      if (openLine === lineNumber) {
        const editor = document.getElementById(`line-editor-${lineNumber}`);
        revealAboveBar(
          editor?.querySelector<HTMLElement>("select, input, button") ?? null,
          editor?.closest("li"),
        );
      } else {
        focusEditorRef.current = lineNumber;
        setOpenLine(lineNumber);
      }
      return;
    }
    if (firstUnresolvedMissing) {
      const select = document.getElementById(`missing-${firstUnresolvedMissing.playerId}`);
      revealAboveBar(select, select?.closest("li"));
      return;
    }
    if (missingReason) {
      revealAboveBar(document.getElementById("confirm-reason"));
      return;
    }
    const review = document.getElementById("preview-review");
    review?.focus();
    review?.scrollIntoView({ block: "start" });
  }

  const nextStepLabel = firstBlockingLine
    ? `Next: fix ${plural(blockingLineCount, "line", "lines")}`
    : firstUnresolvedMissing && diff
      ? `Next: choose action for ${plural(diff.unresolvedMissingCount, "missing player", "missing players")}`
      : missingReason
        ? "Next: enter reason"
        : "Review changes";

  const renderLine = (item: EvaluatedLine, inAttention: boolean) => (
    <RosterPreviewLineItem
      key={item.line.lineNumber}
      item={item}
      inAttention={inAttention}
      isOpen={openLine === item.line.lineNumber}
      onToggle={() => toggleLine(item.line.lineNumber)}
      sortedPlayers={sortedPlayers}
      playerById={playerById}
      newPlayerDraft={newPlayerDrafts[item.line.lineNumber] ?? item.line.lookupName}
      onNewPlayerDraftChange={(val) =>
        setNewPlayerDrafts((prev) => ({ ...prev, [item.line.lineNumber]: val }))
      }
      onCreatePlayer={() => handleCreatePlayerInline(item.line)}
      creating={creatingLine === item.line.lineNumber}
      error={lineError[item.line.lineNumber] ?? null}
      onUpdate={(patch) => {
        updateOverride(item.line.lineNumber, patch);
        // Ignoring or restoring a healthy line moves it between groups; close its editor.
        if (!inAttention && patch.ignored !== undefined) setOpenLine(null);
      }}
    />
  );

  const isReimport = sessionStatus === "confirmed";
  const pasteControls = (
    <>
      <p className="muted">
        {isReimport
          ? "Re-importing shows a diff against the current roster. Players missing from a new paste are never removed automatically."
          : "Confirm the roster after the session so charges reflect who actually played. Only the top session block is parsed; pasted text is never stored."}
      </p>

      {isFutureSession ? (
        <div role="status" className="banner-warning">
          <strong>Future session ({sessionDate}):</strong> you can paste and preview players for
          planning, but confirming and posting charges is only available on or after the session
          date (today is {todayInSessionTz} in {sessionTimezone}).
        </div>
      ) : null}

      <div className="field">
        <label htmlFor="signal-roster-paste">Signal roster text</label>
        <textarea
          id="signal-roster-paste"
          name="signal_roster_paste"
          rows={parsed ? 3 : 6}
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
    </>
  );

  const preview =
    parsed && diff ? (
      <div className="stack">
        <div className="section-head">
          <h3 id="preview-heading" tabIndex={-1}>
            Roster preview
          </h3>
        </div>
        {isReimport ? (
          // A re-import names who stays confirmed apart from what changes in
          // money, so the headline agrees with the breakdown (review-1 B2).
          <p className="stat-line" id="preview-summary">
            Confirmed after this: <strong>{diff.projectedConfirmedCount}</strong> · New charges:{" "}
            <strong>{diff.newChargesCount}</strong> · Reversals:{" "}
            <strong>{diff.reversalsCount}</strong> · Waitlisted: {diff.projectedWaitlistedCount} ·
            To resolve: <strong>{blockingLineCount + diff.unresolvedMissingCount}</strong>
          </p>
        ) : (
          <p className="stat-line" id="preview-summary">
            Will be charged: <strong>{diff.newChargesCount}</strong> · Waitlisted:{" "}
            {diff.projectedWaitlistedCount} · To resolve:{" "}
            <strong>{blockingLineCount + diff.unresolvedMissingCount}</strong>
          </p>
        )}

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

        {attentionItems.length > 0 ? (
          <div className="attention">
            <h4 id="preview-attention">Needs your decision ({attentionItems.length})</h4>
            <ul className="list" aria-labelledby="preview-attention">
              {attentionItems.map((item) => renderLine(item, true))}
            </ul>
          </div>
        ) : null}

        {diff.missingRows.length > 0 ? (
          <div className="attention">
            <h4 id="preview-missing">Missing from paste ({diff.missingRows.length})</h4>
            <p className="muted">
              These players are on this session but not in the pasted list. They stay unless you
              choose Withdraw or Move to waitlisted.
            </p>
            <ul className="list" aria-labelledby="preview-missing">
              {diff.missingRows.map((missing) => (
                <li key={missing.playerId} className="row">
                  <div className="row-main">
                    <strong>{missing.playerDisplayName}</strong>
                    <span className="row-meta">
                      currently {missing.currentStatus}
                      {missing.hasActiveCharge
                        ? ` · ${formatCharged(missing.activeChargeCents)}`
                        : ""}
                    </span>
                  </div>
                  <div className="field row-action">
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
                  </div>
                  {missing.choice ? (
                    <p className="muted row-note">
                      {missing.choice === "keep"
                        ? `Selected: Keep as ${missing.currentStatus} — no charge change.`
                        : `Selected: ${missing.choice === "withdraw" ? "Withdraw" : "Move to waitlisted"}${
                            missing.hasActiveCharge
                              ? ` — reverses ${formatEuros(missing.activeChargeCents)} charge.`
                              : " — no charge change."
                          }`}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {parsed.detectedHeader ? (
          <p className="muted">
            Parsed top block: <strong>{parsed.detectedHeader}</strong>
            {parsed.ignoredSecondSessionHeader
              ? ` · Ignored second session (${parsed.ignoredSecondSessionHeader}) and footer.`
              : ""}
          </p>
        ) : null}

        {unclearLines.length > 0 ? (
          <div className="section">
            <h4 id="preview-unclear">Needs classification ({unclearLines.length})</h4>
            <ul className="list" aria-labelledby="preview-unclear">
              {unclearLines.map((item) => renderLine(item, false))}
            </ul>
          </div>
        ) : null}

        <div className="section">
          <h4 id="preview-confirmed">Confirmed ({confirmedLines.length})</h4>
          {confirmedLines.length === 0 ? (
            <p className="muted">No other confirmed lines.</p>
          ) : (
            <ul className="list" aria-labelledby="preview-confirmed">
              {confirmedLines.map((item) => renderLine(item, false))}
            </ul>
          )}
        </div>

        <div className="section">
          <h4 id="preview-waitlisted">Waitlisted — no charge ({waitlistedLines.length})</h4>
          {waitlistedLines.length === 0 ? (
            <p className="muted">No other waitlisted lines.</p>
          ) : (
            <ul className="list" aria-labelledby="preview-waitlisted">
              {waitlistedLines.map((item) => renderLine(item, false))}
            </ul>
          )}
        </div>

        {ignoredLines.length > 0 ? (
          <div className="section">
            <h4 id="preview-ignored">Ignored lines ({ignoredLines.length})</h4>
            <ul className="list" aria-labelledby="preview-ignored">
              {ignoredLines.map((item) => (
                <li key={item.line.lineNumber} className="row" data-line={item.line.lineNumber}>
                  <span className="row-main muted">
                    {item.line.slotLabel ? `${item.line.slotLabel} ` : ""}
                    {item.line.rawName}
                  </span>
                  <span className="row-action">
                    <button
                      type="button"
                      className="button-link"
                      onClick={() => updateOverride(item.line.lineNumber, { ignored: false })}
                    >
                      Restore
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="section" id="preview-review" tabIndex={-1}>
          <h4>Charge effect before confirmation</h4>
          {noChanges ? (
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
                  {diff.reversalsCount}
                  {diff.reversalsCount > 0 ? ` · ${formatReversed(diff.reversalsCents)}` : ""}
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
                  {formatSignedEuros(diff.netChargeDeltaCents)} change)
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
                      {row.playerDisplayName}: {row.fromStatus ?? "not on roster"} → {row.toStatus}{" "}
                      ·{" "}
                      <span className="amount">
                        {row.chargeDeltaCents > 0
                          ? formatCharged(row.chargeDeltaCents)
                          : row.chargeDeltaCents < 0
                            ? formatReversed(row.chargeDeltaCents)
                            : "no charge change"}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}

          {diff.requiresReason ? (
            <div className="field">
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
              Resolve {plural(blockingLineCount, "line", "lines")} marked unresolved, ambiguous,
              duplicate, or unclear before confirming.
            </p>
          ) : null}
          {diff.unresolvedMissingCount > 0 ? (
            <p className="msg-error">
              Choose an action for {plural(diff.unresolvedMissingCount, "player", "players")}{" "}
              missing from the paste.
            </p>
          ) : null}
          {missingReason ? (
            <p className="muted">Enter a reason of at least 3 characters to apply changes.</p>
          ) : null}
        </div>

        <div className="action-bar" role="group" aria-label="Confirm roster">
          <p className="action-bar-effect">
            {noChanges ? (
              <>No financial effect · {formatSessionTotal(diff.projectedTotalChargesCents)}</>
            ) : (
              <>
                New: {formatCharged(diff.newChargesCents)}
                {diff.reversalsCents !== 0
                  ? ` · ${formatReversed(diff.reversalsCents)}`
                  : ""} · <strong>{formatSessionTotal(diff.projectedTotalChargesCents)}</strong>
              </>
            )}
          </p>
          {nextStepLabel !== "Review changes" || !canConfirm ? (
            <button type="button" className="button-secondary" onClick={goToNextStep}>
              {nextStepLabel}
            </button>
          ) : (
            <button type="button" className="button-link" onClick={goToNextStep}>
              Review changes
            </button>
          )}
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
    ) : null;

  const errorLine = confirmError ? (
    <p role="alert" className="msg-error" tabIndex={-1} ref={errorRef}>
      {confirmError}
    </p>
  ) : null;

  if (isReimport) {
    return (
      <section className="section" aria-label="Re-import from Signal">
        {errorLine}
        <details
          className="disclosure disclosure-section"
          open={parsed !== null || rawText !== "" || undefined}
        >
          <summary>Re-import from Signal</summary>
          <div className="stack">
            {pasteControls}
            {preview}
          </div>
        </details>
      </section>
    );
  }

  return (
    <section className="section" aria-labelledby="paste-heading">
      <h2 id="paste-heading">Paste Signal roster</h2>
      {pasteControls}
      {errorLine}
      {preview}
    </section>
  );
}

type LineItemProps = {
  item: EvaluatedLine;
  inAttention: boolean;
  isOpen: boolean;
  onToggle: () => void;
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
  inAttention,
  isOpen,
  onToggle,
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
  const label = `${line.slotLabel ? `${line.slotLabel} ` : ""}${line.note ? line.lookupName : line.rawName}`;
  const showTarget =
    resolvedPlayer &&
    normalizeRosterLabel(resolvedPlayer.displayName) !== normalizeRosterLabel(line.lookupName);
  const toggleText = isOpen ? "Done" : item.hasBlocker ? "Fix" : "Change";
  const editorId = `line-editor-${line.lineNumber}`;

  return (
    <li className="row" data-line={line.lineNumber}>
      <div className="row-main">
        <strong className="row-name">{label}</strong>
        {showTarget ? <span>→ {resolvedPlayer.displayName}</span> : null}
        {!ov.playerId && line.matchType === "alias" && resolvedPlayer ? (
          <span className="marker">alias</span>
        ) : null}
        {line.note ? <span className="marker">{line.note}</span> : null}
        {item.ignored ? <span className="marker">Ignored</span> : null}
        {!item.ignored && needsPlayer ? (
          <span className="marker marker-warn">{isAmbiguous ? "Ambiguous" : "Unresolved"}</span>
        ) : null}
        {isDuplicate ? <span className="marker marker-danger">Duplicate</span> : null}
        {needsSection ? <span className="marker marker-warn">Unclear status</span> : null}
        {inAttention && !item.hasBlocker && !item.ignored ? (
          <span className="marker marker-ok">Resolved</span>
        ) : null}
      </div>
      <span className="row-action">
        <button
          type="button"
          className="button-secondary button-compact"
          aria-expanded={isOpen}
          aria-controls={isOpen ? editorId : undefined}
          aria-label={`${toggleText} ${label}`}
          onClick={onToggle}
        >
          {toggleText}
        </button>
      </span>

      {isOpen ? (
        <div className="row-editor" id={editorId}>
          {line.unclearReason && needsSection ? (
            <p className="muted">{line.unclearReason}</p>
          ) : null}
          {isDuplicate ? (
            <p className="msg-error">
              Duplicate entry — ignore one copy or select a different player.
            </p>
          ) : null}
          {!item.ignored && needsPlayer ? (
            <p className="muted">
              {isAmbiguous
                ? "Several players match this name. Pick the right one."
                : `No player matches “${line.lookupName}”. Pick a player or create one.`}
            </p>
          ) : null}

          {item.ignored ? (
            <p className="muted">This line is ignored and will not be confirmed.</p>
          ) : (
            <>
              <div className="field">
                <label htmlFor={`player-${line.lineNumber}`}>
                  {isAmbiguous
                    ? "Pick the right player (ambiguous match)"
                    : "Match to existing player"}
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
                        normalizeRosterLabel(p.displayName) ===
                          normalizeRosterLabel(line.lookupName);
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
                    className="button-secondary"
                    onClick={onCreatePlayer}
                    disabled={creating || !newPlayerDraft.trim()}
                  >
                    {creating ? "Creating..." : "Create player"}
                  </button>
                </div>
              ) : null}
            </>
          )}

          {error ? (
            <p role="alert" className="msg-error">
              {error}
            </p>
          ) : null}

          <div className="form-row">
            {item.ignored ? null : (
              <div className="field field-grow">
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
                  {effectiveSection === "unclear" ? (
                    <option value="">Choose status...</option>
                  ) : null}
                  <option value="confirmed">Confirmed</option>
                  <option value="waitlisted">Waitlisted (no charge)</option>
                </select>
              </div>
            )}
            <button
              type="button"
              className="button-secondary"
              onClick={() => onUpdate({ ignored: !item.ignored })}
            >
              {item.ignored ? "Restore line" : "Ignore line"}
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
