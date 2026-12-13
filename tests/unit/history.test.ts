import { describe, expect, it } from "vitest";
import {
  buildSessionTimeline,
  type HistoryAuditInput,
  type HistoryLedgerInput,
} from "@/lib/history";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OP1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OP2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OP3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function charge(
  id: string,
  playerName: string,
  operationId: string | null,
  createdAt: string,
  entryType = "charge",
): HistoryLedgerInput {
  return {
    id,
    playerId: `p-${playerName}`,
    playerName,
    entryType,
    amountCents: entryType === "charge" ? -300 : 300,
    operationId,
    note: entryType === "charge_reversal" ? "No-show" : null,
    createdAt,
    createdBy: ME,
  };
}

function audit(
  id: string,
  eventType: string,
  operationId: string | null,
  createdAt: string,
  details: Record<string, unknown> = {},
  reason: string | null = null,
  actorUserId: string | null = ME,
): HistoryAuditInput {
  return { id, eventType, reason, createdAt, actorUserId, operationId, details };
}

describe("session history timeline (UI decision 4a)", () => {
  const ledger: HistoryLedgerInput[] = [
    charge("l1", "Anna", `${OP1}:r1:charge`, "2026-11-30T20:00:00Z"),
    charge("l2", "Bram", `${OP1}:r2:charge`, "2026-11-30T20:00:00Z"),
    charge("l3", "Cleo", `${OP1}:r3:charge`, "2026-11-30T20:00:00Z"),
    charge("l4", "Dirk", `${OP1}:r4:charge`, "2026-11-30T20:00:00Z"),
    charge("l5", "Hugo", `${OP2}:r5:charge`, "2026-11-30T21:00:00Z"),
    charge("l6", "Anna", OP3, "2026-11-30T22:00:00Z", "charge_reversal"),
    charge("l7", "Orphan", null, "2026-11-30T19:00:00Z"),
  ];
  const audits: HistoryAuditInput[] = [
    audit("a0", "session_created", null, "2026-11-29T10:00:00Z"),
    audit("a1", "roster_confirmed", OP1, "2026-11-30T20:00:00Z", { net_charges_cents: 1200 }),
    audit(
      "a2",
      "roster_confirmed",
      OP2,
      "2026-11-30T21:00:00Z",
      { net_charges_cents: 1500 },
      "Late reserve",
      OTHER,
    ),
    audit(
      "a3",
      "registration_corrected",
      OP3,
      "2026-11-30T22:00:00Z",
      { player_id: "p-Anna", from_status: "confirmed", to_status: "withdrawn" },
      "No-show",
    ),
  ];

  const timeline = buildSessionTimeline({
    ledger,
    audits,
    currentUserId: ME,
    playerName: (id) => id.replace(/^p-/, ""),
  });

  it("groups ledger rows by operation, newest first", () => {
    expect(timeline.map((e) => e.title)).toEqual([
      "Anna withdrawn",
      "Roster changed",
      "Roster confirmed",
      "Orphan charged €3.00",
      "Session created",
    ]);
  });

  it("labels each operation from its own ledger rows, not the session total", () => {
    const [correction, changed, confirmed] = timeline;
    expect(confirmed.summary).toBe("4 charged €12.00");
    expect(confirmed.lines).toHaveLength(4);
    expect(confirmed.sessionTotalCents).toBe(1200);
    expect(changed.summary).toBe("Hugo charged €3.00");
    expect(changed.sessionTotalCents).toBe(1500);
    expect(correction.summary).toBe("€3.00 charge reversed");
    expect(correction.reason).toBe("No-show");
    expect(correction.lines).toEqual([{ id: "l6", name: "Anna", amountText: "reversed −€3.00" }]);
  });

  it("says added for a late addition without a previous status", () => {
    const late = buildSessionTimeline({
      ledger: [],
      audits: [
        audit("x", "registration_corrected", OP1, "2026-11-30T20:00:00Z", {
          player_id: "p-Zoe",
          from_status: null,
          to_status: "waitlisted",
        }),
      ],
      currentUserId: ME,
      playerName: (id) => id.replace(/^p-/, ""),
    });
    expect(late[0].title).toBe("Zoe added to waitlist");
    expect(late[0].summary).toBe("no charge change");
  });

  it("names the actor only when it is another admin", () => {
    expect(timeline.find((e) => e.title === "Roster changed")?.byOtherAdmin).toBe(true);
    expect(timeline.find((e) => e.title === "Roster confirmed")?.byOtherAdmin).toBe(false);
  });

  it("keeps ledger rows without an audit event as their own row", () => {
    const orphan = timeline.find((e) => e.key === "l7");
    expect(orphan?.lines).toEqual([]);
    expect(orphan?.title).toBe("Orphan charged €3.00");
  });
});
