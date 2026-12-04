import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeRosterDiff, type ExistingRegistration } from "@/lib/roster/diff";
import {
  matchParsedRoster,
  normalizeRosterLabel,
  parseSignalRoster,
  type DirectoryAlias,
  type DirectoryPlayer,
} from "@/lib/roster/parser";

const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures/rosters");

function readFixture(name: string): string {
  return readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

function makePlayer(id: string, displayName: string): DirectoryPlayer {
  return {
    id,
    displayName,
    normalizedName: normalizeRosterLabel(displayName),
    active: true,
  };
}

function makeAlias(id: string, playerId: string, alias: string): DirectoryAlias {
  return {
    id,
    playerId,
    alias,
    normalizedAlias: normalizeRosterLabel(alias),
  };
}

describe("Signal roster parser against anonymized Q2 fixtures (ADR-006, §10)", () => {
  it("parses monday-01: top session only, skips blank slot 01., extracts (bibs), ignores empty R1-R4 and Friday block", () => {
    const parsed = parseSignalRoster(readFixture("monday-01.txt"));

    expect(parsed.detectedDate).toBe("2026-11-16");
    expect(parsed.detectedHeader).toContain("Monday 16.11.2026");
    expect(parsed.ignoredSecondSessionHeader).toContain("Friday 20.11.2026");
    expect(parsed.ignoredHeaderLines).toBeGreaterThanOrEqual(5);
    expect(parsed.ignoredFooterLines).toBeGreaterThan(0);
    // Slot 01. plus empty R1..R4 = 5 blank slots.
    expect(parsed.ignoredBlankSlots).toBe(5);

    expect(parsed.entries).toHaveLength(17);
    expect(parsed.entries.every((e) => e.section === "confirmed")).toBe(true);

    const bibsEntry = parsed.entries.find((e) => e.slotLabel === "13.");
    expect(bibsEntry?.rawName).toBe("Bas (bibs)");
    expect(bibsEntry?.lookupName).toBe("Bas");
    expect(bibsEntry?.note).toBe("bibs");

    // Trailing space trimmed.
    const hannes = parsed.entries.find((e) => e.slotLabel === "08.");
    expect(hannes?.lookupName).toBe("Hannes");
    expect(hannes?.normalizedName).toBe("hannes");
  });

  it("parses monday-02: keeps going across separator rule before reserve notice, skips blanks 06/14/17 and R1-R4", () => {
    const parsed = parseSignalRoster(readFixture("monday-02.txt"));

    expect(parsed.detectedDate).toBe("2026-11-23");
    expect(parsed.ignoredSecondSessionHeader).toContain("Friday 27.11.2026");
    expect(parsed.entries).toHaveLength(15);
    expect(parsed.ignoredBlankSlots).toBe(7); // 3 blank player slots + 4 blank R1..R4
    expect(parsed.entries.map((e) => e.lookupName)).toContain("Niels B");
    expect(parsed.entries.map((e) => e.lookupName)).not.toContain("Pieter"); // second session
  });

  it("parses monday-03: handles (bibs) on slot 01, R1-R5 blanks, and quiz/LAN/card footer", () => {
    const parsed = parseSignalRoster(readFixture("monday-03.txt"));

    expect(parsed.detectedDate).toBe("2026-11-30");
    expect(parsed.ignoredSecondSessionHeader).toContain("Friday 04.12.2026");
    expect(parsed.entries).toHaveLength(17);
    expect(parsed.entries[0]?.lookupName).toBe("Bram");
    expect(parsed.entries[0]?.note).toBe("bibs");
    expect(parsed.ignoredBlankSlots).toBe(6); // slot 08 + R1..R5
  });

  it("parses friday-01: 22 confirmed, missing space 20.Mateo, lowercase bennie, trailing dot preserved for explicit review", () => {
    const parsed = parseSignalRoster(readFixture("friday-01.txt"));

    expect(parsed.detectedDate).toBe("2026-11-20");
    expect(parsed.ignoredSecondSessionHeader).toContain("Monday 23.11.2026");
    expect(parsed.entries).toHaveLength(22);
    expect(parsed.entries.every((e) => e.section === "confirmed")).toBe(true);

    const slot20 = parsed.entries.find((e) => e.slotLabel === "20.");
    expect(slot20?.lookupName).toBe("Mateo");

    const slot13 = parsed.entries.find((e) => e.slotLabel === "13.");
    expect(slot13?.normalizedName).toBe("bennie");

    // Trailing period is NOT silently stripped: exact matching keeps it visible for admin review.
    const slot16 = parsed.entries.find((e) => e.slotLabel === "16.");
    expect(slot16?.rawName).toBe("Ruben.");
    expect(slot16?.lookupName).toBe("Ruben.");
  });

  it("parses friday-02: 19 confirmed, diacritic preserved, missing space 18.Twan, unknown parenthetical (first!) kept raw", () => {
    const parsed = parseSignalRoster(readFixture("friday-02.txt"));

    expect(parsed.detectedDate).toBe("2026-11-27");
    expect(parsed.ignoredSecondSessionHeader).toContain("Monday 30.11.2026");
    expect(parsed.entries).toHaveLength(19);

    const slot01 = parsed.entries.find((e) => e.slotLabel === "01.");
    expect(slot01?.lookupName).toBe("Ruben (first!)");
    expect(slot01?.note).toBeNull();

    const slot12 = parsed.entries.find((e) => e.slotLabel === "12.");
    expect(slot12?.lookupName).toBe("Gökhan");
    expect(slot12?.normalizedName).toBe("gökhan");

    const slot18 = parsed.entries.find((e) => e.slotLabel === "18.");
    expect(slot18?.lookupName).toBe("Twan");
  });

  it("parses monday-with-reserves: captures R1 and R2 as waitlisted even across a separator rule before ⚠️", () => {
    const parsed = parseSignalRoster(readFixture("monday-with-reserves.txt"));

    expect(parsed.detectedDate).toBe("2026-11-30");
    const confirmed = parsed.entries.filter((e) => e.section === "confirmed");
    const waitlisted = parsed.entries.filter((e) => e.section === "waitlisted");

    expect(confirmed).toHaveLength(18);
    expect(waitlisted).toHaveLength(2);
    expect(waitlisted[0]?.lookupName).toBe("Hugo");
    expect(waitlisted[0]?.waitlistPosition).toBe(1);
    expect(waitlisted[1]?.lookupName).toBe("Bas");
    expect(waitlisted[1]?.waitlistPosition).toBe(2);
  });
});

describe("Signal roster parser edge cases (bullets, headings, unclear lines)", () => {
  it("supports bulleted lists, explicit waiting-list headings, and pastes without header boilerplate", () => {
    const text = [
      "Confirmed:",
      "- Bram",
      "• Mila",
      "* Timo",
      "",
      "Waiting list:",
      "- Hugo",
      "- Bas",
    ].join("\n");

    const parsed = parseSignalRoster(text);
    expect(parsed.detectedDate).toBeNull();
    expect(parsed.entries.map((e) => [e.lookupName, e.section, e.waitlistPosition])).toEqual([
      ["Bram", "confirmed", null],
      ["Mila", "confirmed", null],
      ["Timo", "confirmed", null],
      ["Hugo", "waitlisted", 1],
      ["Bas", "waitlisted", 2],
    ]);
  });

  it("marks unformatted lines and uncertain markers as unclear so no charge is ever guessed (A09)", () => {
    const text = [
      "🗓️ Monday 16.11.2026",
      "01. Bram",
      "02. Mila (maybe)",
      "03. Timo ?",
      "04. Lukas (+1)",
      "Just a bare name without numbering",
    ].join("\n");

    const parsed = parseSignalRoster(text);
    expect(parsed.entries.map((e) => [e.rawName, e.section])).toEqual([
      ["Bram", "confirmed"],
      ["Mila (maybe)", "unclear"],
      ["Timo ?", "unclear"],
      ["Lukas (+1)", "unclear"],
      ["Just a bare name without numbering", "unclear"],
    ]);
    expect(parsed.entries[1]?.unclearReason).toBeTruthy();
    expect(parsed.entries[4]?.unclearReason).toBeTruthy();
  });
});

describe("Directory matching: exact name, alias, no fuzzy matching, ambiguity and duplicates (A09)", () => {
  const players = [
    makePlayer("p-bram", "Bram"),
    makePlayer("p-karelian", "Karelian"),
    makePlayer("p-sam-a", "Sam"),
    makePlayer("p-sam-b", "Samuel"),
    makePlayer("p-bennie", "Bennie"),
    makePlayer("p-niels", "Niels"),
    makePlayer("p-niels-b", "Niels B"),
  ];

  const aliases = [
    makeAlias("a-1", "p-karelian", "Karilian"),
    // Intentionally collides with p-sam-a's display_name ("Sam") to test ambiguity handling.
    makeAlias("a-2", "p-sam-b", "Sam"),
  ];

  it("matches exact normalized name, alias, case differences and (bibs) note without fuzzy matching", () => {
    const parsed = parseSignalRoster(
      [
        "01. BRAM (bibs)",
        "02. Karilian",
        "03. bennie",
        "04. Niels",
        "05. Niels B",
        "06. Karelien", // close typo — MUST NOT fuzzy-match Karelian!
      ].join("\n"),
    );

    const matched = matchParsedRoster(parsed.entries, players, aliases);

    expect(matched[0]).toMatchObject({
      resolution: "matched",
      matchType: "name",
      matchedPlayerId: "p-bram",
      note: "bibs",
      duplicate: false,
    });
    expect(matched[1]).toMatchObject({
      resolution: "matched",
      matchType: "alias",
      matchedPlayerId: "p-karelian",
    });
    expect(matched[2]).toMatchObject({
      resolution: "matched",
      matchType: "name",
      matchedPlayerId: "p-bennie",
    });
    expect(matched[3]).toMatchObject({ matchedPlayerId: "p-niels" });
    expect(matched[4]).toMatchObject({ matchedPlayerId: "p-niels-b" });
    expect(matched[5]).toMatchObject({
      resolution: "unresolved",
      matchedPlayerId: null,
    });
  });

  it("flags ambiguous matches when a display name collides with another player's alias", () => {
    const parsed = parseSignalRoster("01. Sam\n");
    const matched = matchParsedRoster(parsed.entries, players, aliases);

    expect(matched[0]).toMatchObject({
      resolution: "ambiguous",
      matchedPlayerId: null,
      candidatePlayerIds: ["p-sam-a", "p-sam-b"],
    });
  });

  it("flags duplicates by both resolved player ID (via alias) and raw label", () => {
    const parsed = parseSignalRoster(
      ["01. Karelian", "02. Karilian", "03. UnknownOne", "R1. UnknownOne"].join("\n"),
    );
    const matched = matchParsedRoster(parsed.entries, players, aliases);

    expect(matched.every((line) => line.duplicate)).toBe(true);
  });
});

describe("Reimport diff and charge calculation (A06, A07, A10, A11, §10)", () => {
  const existing: ExistingRegistration[] = [
    {
      id: "r-1",
      playerId: "p-1",
      playerDisplayName: "Bram",
      status: "confirmed",
      waitlistPosition: null,
      hasActiveCharge: true,
      activeChargeCents: 300,
    },
    {
      id: "r-2",
      playerId: "p-2",
      playerDisplayName: "Mila",
      status: "confirmed",
      waitlistPosition: null,
      hasActiveCharge: true,
      activeChargeCents: 300,
    },
    {
      id: "r-3",
      playerId: "p-3",
      playerDisplayName: "Hugo",
      status: "waitlisted",
      waitlistPosition: 1,
      hasActiveCharge: false,
      activeChargeCents: 0,
    },
  ];

  it("produces zero changes and zero charge delta when reimporting the exact same roster (A06)", () => {
    const diff = computeRosterDiff({
      sessionStatus: "confirmed",
      sessionFeeCents: 300,
      existingRegistrations: existing,
      desiredEntries: [
        { playerId: "p-1", playerDisplayName: "Bram", status: "confirmed", waitlistPosition: null },
        { playerId: "p-2", playerDisplayName: "Mila", status: "confirmed", waitlistPosition: null },
        { playerId: "p-3", playerDisplayName: "Hugo", status: "waitlisted", waitlistPosition: 1 },
      ],
      missingChoices: {},
    });

    expect(diff.changedCount).toBe(0);
    expect(diff.netChargeDeltaCents).toBe(0);
    expect(diff.unresolvedMissingCount).toBe(0);
    expect(diff.requiresReason).toBe(false);
    expect(diff.projectedTotalChargesCents).toBe(600);
  });

  it("never auto-removes a missing player; requires an explicit choice and computes charge reversals when withdrawn (A10)", () => {
    const unresolved = computeRosterDiff({
      sessionStatus: "confirmed",
      sessionFeeCents: 300,
      existingRegistrations: existing,
      desiredEntries: [
        { playerId: "p-1", playerDisplayName: "Bram", status: "confirmed", waitlistPosition: null },
        { playerId: "p-3", playerDisplayName: "Hugo", status: "confirmed", waitlistPosition: null },
      ],
      missingChoices: {},
    });

    expect(unresolved.missingRows).toHaveLength(1);
    expect(unresolved.missingRows[0]?.playerId).toBe("p-2");
    expect(unresolved.unresolvedMissingCount).toBe(1);

    const withdrawn = computeRosterDiff({
      sessionStatus: "confirmed",
      sessionFeeCents: 300,
      existingRegistrations: existing,
      desiredEntries: [
        { playerId: "p-1", playerDisplayName: "Bram", status: "confirmed", waitlistPosition: null },
        { playerId: "p-3", playerDisplayName: "Hugo", status: "confirmed", waitlistPosition: null },
      ],
      missingChoices: { "p-2": "withdraw" },
    });

    expect(withdrawn.unresolvedMissingCount).toBe(0);
    expect(withdrawn.newChargesCount).toBe(1);
    expect(withdrawn.newChargesCents).toBe(300);
    expect(withdrawn.reversalsCount).toBe(1);
    expect(withdrawn.reversalsCents).toBe(300);
    expect(withdrawn.netChargeDeltaCents).toBe(0);
    expect(withdrawn.projectedConfirmedCount).toBe(2);
    expect(withdrawn.projectedTotalChargesCents).toBe(600);
    expect(withdrawn.requiresReason).toBe(true);
  });
});
