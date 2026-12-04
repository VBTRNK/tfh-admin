export type ParsedSection = "confirmed" | "waitlisted" | "unclear";

export type ParsedRosterLine = {
  /** Stable identifier within one parse result (1-based line number). */
  lineNumber: number;
  /** Original trimmed line text. */
  rawLine: string;
  /** Extracted name text after removing slot prefix (e.g. "01." or "R1."). */
  rawName: string;
  /** Name used for exact lookup after stripping the known operational `(bibs)` tag, if present. */
  lookupName: string;
  /** Normalized lookup key (matches `tfh_admin.normalize_label`). */
  normalizedName: string;
  /** Optional operational tag extracted from the line (for example `"bibs"`). */
  note: string | null;
  /** Display label for the slot prefix (e.g. `"01."`, `"R1."`, `"•"`), or null for unformatted lines. */
  slotLabel: string | null;
  /** Parsed section: confirmed, waitlisted, or unclear (requires manual classification). */
  section: ParsedSection;
  /** 1-based waiting-list position when available on waitlisted lines. */
  waitlistPosition: number | null;
  /** Explanation shown to the admin when `section === "unclear"`. */
  unclearReason: string | null;
};

export type ParsedRoster = {
  detectedHeader: string | null;
  detectedDate: string | null;
  entries: ParsedRosterLine[];
  ignoredHeaderLines: number;
  ignoredBlankSlots: number;
  ignoredSecondSessionHeader: string | null;
  ignoredFooterLines: number;
};

export type DirectoryPlayer = {
  id: string;
  displayName: string;
  normalizedName: string;
  active: boolean;
};

export type DirectoryAlias = {
  id: string;
  playerId: string;
  alias: string;
  normalizedAlias: string;
};

export type MatchResolution = "matched" | "unresolved" | "ambiguous";

export type MatchedRosterLine = ParsedRosterLine & {
  resolution: MatchResolution;
  matchType: "name" | "alias" | null;
  matchedPlayerId: string | null;
  candidatePlayerIds: string[];
  duplicate: boolean;
  duplicateReason: string | null;
};

const SEPARATOR_RE = /^[—–\-=_*~\s]{4,}$/;
const URL_RE = /https?:\/\//i;
const PROMO_PREFIX_RE = /^(?:🎮|🃏|🎉|🧠|📣|🍻|🎲)/u;
const HEADER_PREFIX_RE = /^(?:⚽|🕖|🕕|🕗|🕘|🧭|💰|🔥|📍|🏟)/u;

const WEEKDAY_PATTERN =
  "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)";
const DATE_DMY_RE = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/;
const DATE_YMD_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const SESSION_HEADING_WEEKDAY_RE = new RegExp(
  `^(?:[\\p{Extended_Pictographic}\\uFE0F\\s]*)?${WEEKDAY_PATTERN}\\b`,
  "iu",
);
const SESSION_HEADING_CALENDAR_RE = /^(?:🗓️?|📅)\s*/u;

const WAITLIST_HEADING_RE =
  /^(?:(?:⚠️?|⏳|📋|🔄)\s*)?(?:reserve\s*list|reserves?|wait(?:ing)?\s*list|wachtlijst)\b[:\-\s]*$/i;
const WAITLIST_NOTICE_RE = /\b(?:reserve\s*list|wait(?:ing)?\s*list|wachtlijst)\b/i;
const CONFIRMED_HEADING_RE =
  /^(?:(?:✅|⚽|📋)\s*)?(?:confirmed|playing|roster|players|aanwezig)\b[:\-\s]*$/i;

const RESERVE_SLOT_RE = /^R(\d{1,3})\s*[.)]\s*(.*)$/i;
const NUMBERED_SLOT_RE = /^(\d{1,3})\s*[.)]\s*(.*)$/;
const BULLET_SLOT_RE = /^[-•*▪▫–]\s+(.*)$/;

const BIBS_SUFFIX_RE = /\s*\(\s*bibs\s*\)\s*$/i;
const UNCERTAIN_MARKER_RE =
  /\?|\(\s*(?:maybe|tbd|unsure|not\s+sure|if\s+space|reserve\??|guest|\+\s*\d+)\s*\)|\b(?:maybe|tbd|unsure|not\s+sure)\b/i;

/**
 * Normalizes a label identically to Postgres `tfh_admin.normalize_label`:
 * trims outer whitespace, collapses internal whitespace runs, and lowercases.
 */
export function normalizeRosterLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function extractIsoDate(line: string): string | null {
  const ymd = DATE_YMD_RE.exec(line);
  if (ymd) {
    const y = Number.parseInt(ymd[1], 10);
    const m = Number.parseInt(ymd[2], 10);
    const d = Number.parseInt(ymd[3], 10);
    if (isValidDateParts(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  const dmy = DATE_DMY_RE.exec(line);
  if (dmy) {
    const d = Number.parseInt(dmy[1], 10);
    const m = Number.parseInt(dmy[2], 10);
    const y = Number.parseInt(dmy[3], 10);
    if (isValidDateParts(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return null;
}

function isSessionHeading(line: string): { matched: boolean; isoDate: string | null } {
  const isoDate = extractIsoDate(line);
  if (!isoDate) {
    return { matched: false, isoDate: null };
  }
  if (SESSION_HEADING_WEEKDAY_RE.test(line) || SESSION_HEADING_CALENDAR_RE.test(line)) {
    return { matched: true, isoDate };
  }
  // Plain date-only line such as "2026-11-16" or "16.11.2026"
  if (/^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(line)) {
    return { matched: true, isoDate };
  }
  return { matched: false, isoDate: null };
}

function isHeaderBoilerplate(line: string): boolean {
  if (HEADER_PREFIX_RE.test(line)) return true;
  if (URL_RE.test(line)) return true;
  if (/€\s*\d/.test(line)) return true;
  if (/\b\d{1,2}:\d{2}\s*[~–-]\s*\d{1,2}:\d{2}\b/.test(line)) return true;
  return false;
}

function isWaitlistNoticeOrHeading(line: string): boolean {
  if (WAITLIST_HEADING_RE.test(line)) return true;
  if (line.startsWith("⚠️") || line.startsWith("⚠")) {
    return WAITLIST_NOTICE_RE.test(line) || /\bplayers?\s+max\b/i.test(line);
  }
  const wordCount = line.split(/\s+/).length;
  if (wordCount >= 4 && WAITLIST_NOTICE_RE.test(line)) {
    return true;
  }
  return false;
}

function extractNameAndNote(rawRest: string): {
  rawName: string;
  lookupName: string;
  note: string | null;
  uncertain: boolean;
} {
  const rawName = rawRest.trim().replace(/\s+/g, " ");
  let lookupName = rawName;
  let note: string | null = null;

  if (BIBS_SUFFIX_RE.test(rawName)) {
    const stripped = rawName.replace(BIBS_SUFFIX_RE, "").trim();
    if (stripped.length > 0) {
      lookupName = stripped;
      note = "bibs";
    }
  }

  const uncertain = UNCERTAIN_MARKER_RE.test(lookupName);
  return { rawName, lookupName, note, uncertain };
}

/**
 * Pure parser for pasted Signal roster messages.
 *
 * Rules (ADR-006, brief §10):
 * - Uses only the top session block; a second session heading stops parsing.
 * - Ignores header/footer boilerplate, separator rules, and blank numbered/reserve slots.
 * - Treats `R1.`..`Rn.` and entries under a waiting-list/reserve heading as waitlisted.
 * - Marks uncertain or unformatted lines as `unclear` so the admin must classify them explicitly.
 * - Never performs fuzzy name matching.
 */
export function parseSignalRoster(rawText: string): ParsedRoster {
  const lines = rawText.split(/\r?\n/);

  let startedTopSession = false;
  let seenEntryOrSlot = false;
  let currentSection: "confirmed" | "waitlisted" = "confirmed";
  let nextBulletWaitlistPos = 1;

  let detectedHeader: string | null = null;
  let detectedDate: string | null = null;
  let ignoredHeaderLines = 0;
  let ignoredBlankSlots = 0;
  let ignoredSecondSessionHeader: string | null = null;
  let ignoredFooterLines = 0;

  const entries: ParsedRosterLine[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const lineNumber = i + 1;

    if (trimmed === "") {
      continue;
    }

    if (SEPARATOR_RE.test(trimmed)) {
      if (!startedTopSession) {
        ignoredHeaderLines += 1;
      }
      continue;
    }

    const heading = isSessionHeading(trimmed);
    if (heading.matched) {
      if (!startedTopSession) {
        startedTopSession = true;
        detectedHeader = trimmed;
        detectedDate = heading.isoDate;
        currentSection = "confirmed";
        continue;
      }
      // Second session block begins here: stop and ignore the rest of the post.
      ignoredSecondSessionHeader = trimmed;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() !== "") {
          ignoredFooterLines += 1;
        }
      }
      break;
    }

    if (!startedTopSession) {
      if (isHeaderBoilerplate(trimmed) || PROMO_PREFIX_RE.test(trimmed)) {
        ignoredHeaderLines += 1;
        continue;
      }
      // Paste started directly with a roster list or section heading without a header block.
      startedTopSession = true;
    }

    // Stop at promotional footer lines after the top session has started.
    if (seenEntryOrSlot && (PROMO_PREFIX_RE.test(trimmed) || URL_RE.test(trimmed))) {
      for (let j = i; j < lines.length; j += 1) {
        if (lines[j].trim() !== "") {
          ignoredFooterLines += 1;
        }
      }
      break;
    }

    if (isWaitlistNoticeOrHeading(trimmed)) {
      currentSection = "waitlisted";
      continue;
    }

    if (CONFIRMED_HEADING_RE.test(trimmed)) {
      currentSection = "confirmed";
      continue;
    }

    const reserveMatch = RESERVE_SLOT_RE.exec(trimmed);
    if (reserveMatch) {
      seenEntryOrSlot = true;
      currentSection = "waitlisted";
      const pos = Number.parseInt(reserveMatch[1], 10);
      const rest = reserveMatch[2].trim();
      if (rest === "") {
        ignoredBlankSlots += 1;
        continue;
      }
      const { rawName, lookupName, note, uncertain } = extractNameAndNote(rest);
      entries.push({
        lineNumber,
        rawLine: trimmed,
        rawName,
        lookupName,
        normalizedName: normalizeRosterLabel(lookupName),
        note,
        slotLabel: `R${reserveMatch[1]}.`,
        section: uncertain ? "unclear" : "waitlisted",
        waitlistPosition: pos,
        unclearReason: uncertain
          ? "Line contains an uncertainty marker — classify explicitly."
          : null,
      });
      nextBulletWaitlistPos = Math.max(nextBulletWaitlistPos, pos + 1);
      continue;
    }

    const numberedMatch = NUMBERED_SLOT_RE.exec(trimmed);
    if (numberedMatch) {
      seenEntryOrSlot = true;
      const slotNum = Number.parseInt(numberedMatch[1], 10);
      const rest = numberedMatch[2].trim();
      if (rest === "") {
        ignoredBlankSlots += 1;
        continue;
      }
      const { rawName, lookupName, note, uncertain } = extractNameAndNote(rest);
      const isWaitlist = currentSection === "waitlisted";
      entries.push({
        lineNumber,
        rawLine: trimmed,
        rawName,
        lookupName,
        normalizedName: normalizeRosterLabel(lookupName),
        note,
        slotLabel: `${numberedMatch[1]}.`,
        section: uncertain ? "unclear" : currentSection,
        waitlistPosition: isWaitlist ? slotNum : null,
        unclearReason: uncertain
          ? "Line contains an uncertainty marker — classify explicitly."
          : null,
      });
      if (isWaitlist) {
        nextBulletWaitlistPos = Math.max(nextBulletWaitlistPos, slotNum + 1);
      }
      continue;
    }

    const bulletMatch = BULLET_SLOT_RE.exec(trimmed);
    if (bulletMatch) {
      seenEntryOrSlot = true;
      const rest = bulletMatch[1].trim();
      if (rest === "") {
        ignoredBlankSlots += 1;
        continue;
      }
      const { rawName, lookupName, note, uncertain } = extractNameAndNote(rest);
      const isWaitlist = currentSection === "waitlisted";
      const pos = isWaitlist ? nextBulletWaitlistPos : null;
      if (isWaitlist) {
        nextBulletWaitlistPos += 1;
      }
      entries.push({
        lineNumber,
        rawLine: trimmed,
        rawName,
        lookupName,
        normalizedName: normalizeRosterLabel(lookupName),
        note,
        slotLabel: "•",
        section: uncertain ? "unclear" : currentSection,
        waitlistPosition: pos,
        unclearReason: uncertain
          ? "Line contains an uncertainty marker — classify explicitly."
          : null,
      });
      continue;
    }

    // Unformatted text inside the session block: never guess confirmed or waitlisted.
    seenEntryOrSlot = true;
    const { rawName, lookupName, note } = extractNameAndNote(trimmed);
    entries.push({
      lineNumber,
      rawLine: trimmed,
      rawName,
      lookupName,
      normalizedName: normalizeRosterLabel(lookupName),
      note,
      slotLabel: null,
      section: "unclear",
      waitlistPosition: null,
      unclearReason: "Unformatted line — choose Confirmed, Waitlisted, or Ignore.",
    });
  }

  return {
    detectedHeader,
    detectedDate,
    entries,
    ignoredHeaderLines,
    ignoredBlankSlots,
    ignoredSecondSessionHeader,
    ignoredFooterLines,
  };
}

/**
 * Matches parsed roster lines against the player directory using exact normalized
 * display names and aliases only. Never fuzzy-matches. Flags ambiguous matches
 * and duplicate lines (by resolved player ID or by normalized label).
 */
export function matchParsedRoster(
  entries: ParsedRosterLine[],
  players: DirectoryPlayer[],
  aliases: DirectoryAlias[],
): MatchedRosterLine[] {
  const byName = new Map<string, string[]>();
  const byAlias = new Map<string, string[]>();

  for (const player of players) {
    const key = normalizeRosterLabel(player.normalizedName || player.displayName);
    const list = byName.get(key) ?? [];
    if (!list.includes(player.id)) {
      list.push(player.id);
      byName.set(key, list);
    }
  }

  for (const alias of aliases) {
    const key = normalizeRosterLabel(alias.normalizedAlias || alias.alias);
    const list = byAlias.get(key) ?? [];
    if (!list.includes(alias.playerId)) {
      list.push(alias.playerId);
      byAlias.set(key, list);
    }
  }

  function lookupExact(label: string): {
    playerIds: string[];
    matchType: "name" | "alias" | null;
  } {
    const key = normalizeRosterLabel(label);
    const nameMatches = byName.get(key) ?? [];
    const aliasMatches = byAlias.get(key) ?? [];
    const combined = Array.from(new Set([...nameMatches, ...aliasMatches]));
    if (combined.length === 0) {
      return { playerIds: [], matchType: null };
    }
    if (combined.length === 1) {
      return {
        playerIds: combined,
        matchType: nameMatches.length > 0 ? "name" : "alias",
      };
    }
    return { playerIds: combined, matchType: null };
  }

  const matched: MatchedRosterLine[] = entries.map((entry) => {
    // Check full raw name first so an explicit alias always takes precedence over `(bibs)` stripping.
    let result = lookupExact(entry.rawName);
    if (result.playerIds.length === 0 && entry.lookupName !== entry.rawName) {
      result = lookupExact(entry.lookupName);
    }

    if (result.playerIds.length === 1) {
      return {
        ...entry,
        resolution: "matched",
        matchType: result.matchType,
        matchedPlayerId: result.playerIds[0],
        candidatePlayerIds: result.playerIds,
        duplicate: false,
        duplicateReason: null,
      };
    }

    if (result.playerIds.length > 1) {
      return {
        ...entry,
        resolution: "ambiguous",
        matchType: null,
        matchedPlayerId: null,
        candidatePlayerIds: result.playerIds,
        duplicate: false,
        duplicateReason: null,
      };
    }

    return {
      ...entry,
      resolution: "unresolved",
      matchType: null,
      matchedPlayerId: null,
      candidatePlayerIds: [],
      duplicate: false,
      duplicateReason: null,
    };
  });

  // Detect duplicate resolved player IDs and duplicate raw normalized labels.
  const playerCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();

  for (const line of matched) {
    if (line.matchedPlayerId) {
      playerCounts.set(line.matchedPlayerId, (playerCounts.get(line.matchedPlayerId) ?? 0) + 1);
    }
    labelCounts.set(line.normalizedName, (labelCounts.get(line.normalizedName) ?? 0) + 1);
  }

  return matched.map((line) => {
    const dupPlayer = line.matchedPlayerId
      ? (playerCounts.get(line.matchedPlayerId) ?? 0) > 1
      : false;
    const dupLabel = (labelCounts.get(line.normalizedName) ?? 0) > 1;
    if (!dupPlayer && !dupLabel) {
      return line;
    }
    return {
      ...line,
      duplicate: true,
      duplicateReason: dupPlayer
        ? "This player appears more than once in the pasted roster."
        : "This name appears more than once in the pasted roster.",
    };
  });
}
