import { formatCharged, formatEuros, formatLedgerAmount, formatReversed } from "@/lib/format";

// Builds the session History timeline (UI decision 4a): one entry per
// operation, newest first. An audit event's operation_id (a uuid) links the
// ledger rows it wrote: a roster confirmation writes
// `<uuid>:<registration>:charge|charge_reversal`, a correction the bare `<uuid>`.

export type HistoryLedgerInput = {
  id: string;
  playerId: string;
  playerName: string;
  entryType: string;
  amountCents: number;
  operationId: string | null;
  note: string | null;
  createdAt: string;
  createdBy: string;
};

export type HistoryAuditInput = {
  id: string;
  eventType: string;
  reason: string | null;
  createdAt: string;
  actorUserId: string | null;
  operationId: string | null;
  details: Record<string, unknown>;
};

export type TimelinePlayerLine = {
  id: string;
  name: string;
  amountText: string;
};

export type TimelineEntry = {
  key: string;
  createdAt: string;
  title: string;
  summary: string | null;
  reason: string | null;
  sessionTotalCents: number | null;
  byOtherAdmin: boolean;
  lines: TimelinePlayerLine[];
};

function baseOperationId(operationId: string | null): string | null {
  if (!operationId) return null;
  const head = operationId.split(":")[0];
  return head.length > 0 ? head.toLowerCase() : null;
}

function sumAbs(rows: HistoryLedgerInput[]): number {
  return rows.reduce((total, row) => total + Math.abs(row.amountCents), 0);
}

function statusVerb(status: unknown, fromStatus: unknown): string {
  if (fromStatus === null || fromStatus === undefined) {
    if (status === "confirmed") return "added as confirmed";
    if (status === "waitlisted") return "added to waitlist";
  }
  if (status === "withdrawn") return "withdrawn";
  if (status === "waitlisted") return "moved to waitlist";
  if (status === "confirmed") return "confirmed";
  return "updated";
}

// What one operation's own ledger rows did, in words.
export function describeLedgerEffect(rows: HistoryLedgerInput[]): string {
  const charges = rows.filter((r) => r.entryType === "charge");
  const reversals = rows.filter((r) => r.entryType === "charge_reversal");
  if (rows.length === 0) return "no charge change";
  if (rows.length === 1) {
    const [row] = rows;
    if (row.entryType === "charge") return `${row.playerName} ${formatCharged(row.amountCents)}`;
    if (row.entryType === "charge_reversal") {
      return `${row.playerName} · ${formatEuros(Math.abs(row.amountCents))} charge reversed`;
    }
    return `${row.playerName} ${formatLedgerAmount(row.entryType, row.amountCents)}`;
  }
  const parts: string[] = [];
  if (charges.length > 0) parts.push(`${charges.length} ${formatCharged(sumAbs(charges))}`);
  if (reversals.length > 0) parts.push(`${reversals.length} ${formatReversed(sumAbs(reversals))}`);
  return parts.join(" · ");
}

function correctionEffect(rows: HistoryLedgerInput[]): string {
  if (rows.length === 0) return "no charge change";
  const charges = rows.filter((r) => r.entryType === "charge");
  const reversals = rows.filter((r) => r.entryType === "charge_reversal");
  const parts: string[] = [];
  if (charges.length > 0) parts.push(formatCharged(sumAbs(charges)));
  if (reversals.length > 0) parts.push(`${formatEuros(sumAbs(reversals))} charge reversed`);
  return parts.join(" · ");
}

export function buildSessionTimeline({
  ledger,
  audits,
  currentUserId,
  playerName,
}: {
  ledger: HistoryLedgerInput[];
  audits: HistoryAuditInput[];
  currentUserId: string;
  playerName: (playerId: string) => string;
}): TimelineEntry[] {
  const ledgerByOperation = new Map<string, HistoryLedgerInput[]>();
  const ungrouped: HistoryLedgerInput[] = [];
  for (const row of ledger) {
    const base = baseOperationId(row.operationId);
    if (!base) {
      ungrouped.push(row);
      continue;
    }
    const list = ledgerByOperation.get(base) ?? [];
    list.push(row);
    ledgerByOperation.set(base, list);
  }

  const chronological = [...audits].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const usedOperations = new Set<string>();
  let rosterConfirmations = 0;
  const entries: TimelineEntry[] = [];

  for (const audit of chronological) {
    const base = baseOperationId(audit.operationId);
    const rows = base ? (ledgerByOperation.get(base) ?? []) : [];
    if (base && rows.length > 0) usedOperations.add(base);
    const byOtherAdmin = audit.actorUserId !== null && audit.actorUserId !== currentUserId;
    const lines = rows
      .map((row) => ({
        id: row.id,
        name: row.playerName,
        amountText: formatLedgerAmount(row.entryType, row.amountCents),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    let title: string;
    let summary: string | null = null;
    let sessionTotalCents: number | null = null;

    if (audit.eventType === "roster_confirmed") {
      rosterConfirmations += 1;
      title = rosterConfirmations === 1 ? "Roster confirmed" : "Roster changed";
      summary = describeLedgerEffect(rows);
      const total = audit.details.net_charges_cents;
      sessionTotalCents = typeof total === "number" ? total : null;
    } else if (audit.eventType === "registration_corrected") {
      const playerId = audit.details.player_id;
      const name = typeof playerId === "string" ? playerName(playerId) : "Player";
      title = `${name} ${statusVerb(audit.details.to_status, audit.details.from_status)}`;
      summary = correctionEffect(rows);
    } else if (audit.eventType === "session_created") {
      title = "Session created";
    } else {
      title = audit.eventType;
    }

    entries.push({
      key: audit.id,
      createdAt: audit.createdAt,
      title,
      summary,
      reason: audit.reason,
      sessionTotalCents,
      byOtherAdmin,
      lines,
    });
  }

  // Ledger rows without a matching audit event stay visible on their own.
  const orphans = [
    ...ungrouped,
    ...[...ledgerByOperation.entries()]
      .filter(([base]) => !usedOperations.has(base))
      .flatMap(([, rows]) => rows),
  ];
  for (const row of orphans) {
    entries.push({
      key: row.id,
      createdAt: row.createdAt,
      title: `${row.playerName} ${formatLedgerAmount(row.entryType, row.amountCents)}`,
      summary: null,
      reason: row.note,
      sessionTotalCents: null,
      byOtherAdmin: row.createdBy !== currentUserId,
      lines: [],
    });
  }

  return entries.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.key.localeCompare(a.key),
  );
}
