import { formatEuros, formatUtcTimestamp } from "@/lib/format";

export type SessionLedgerHistoryItem = {
  id: string;
  playerDisplayName: string;
  entryType: string;
  amountCents: number;
  reversalOfId: string | null;
  note: string | null;
  createdAt: string;
  createdBy: string;
};

export type SessionAuditHistoryItem = {
  id: string;
  eventType: string;
  reason: string | null;
  createdAt: string;
  details: Record<string, unknown>;
};

function entryLabel(entryType: string): string {
  if (entryType === "charge") return "Charge";
  if (entryType === "charge_reversal") return "Charge reversal";
  return entryType;
}

function eventLabel(eventType: string): string {
  if (eventType === "session_created") return "Session created";
  if (eventType === "roster_confirmed") return "Roster confirmed";
  if (eventType === "registration_corrected") return "Registration corrected";
  return eventType;
}

export function SessionHistoryPanel({
  ledgerEntries,
  auditEvents,
  currentUserId,
}: {
  ledgerEntries: SessionLedgerHistoryItem[];
  auditEvents: SessionAuditHistoryItem[];
  currentUserId: string;
}) {
  return (
    <section className="card stack">
      <h2>History</h2>

      <div className="stack">
        <h3>Financial ledger ({ledgerEntries.length})</h3>
        {ledgerEntries.length === 0 ? (
          <p className="muted">No charges or reversals recorded yet.</p>
        ) : (
          <ul className="roster-line-list">
            {ledgerEntries.map((entry) => (
              <li key={entry.id} className="roster-line-card">
                <div className="session-main">
                  <strong>{entry.playerDisplayName}</strong>
                  <span
                    className={`badge ${entry.entryType === "charge_reversal" ? "badge-warn" : ""}`}
                  >
                    {entryLabel(entry.entryType)}
                  </span>
                  <strong>{formatEuros(entry.amountCents)}</strong>
                </div>
                <div className="session-meta muted">
                  <span>{formatUtcTimestamp(entry.createdAt)}</span>
                  <span>Actor: {entry.createdBy === currentUserId ? "you" : "admin"}</span>
                  {entry.reversalOfId ? <span>Reverses earlier charge</span> : null}
                </div>
                {entry.note ? <p className="muted">Reason: {entry.note}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="stack">
        <h3>Roster audit events ({auditEvents.length})</h3>
        {auditEvents.length === 0 ? (
          <p className="muted">No audit events recorded yet.</p>
        ) : (
          <ul className="roster-line-list">
            {auditEvents.map((event) => (
              <li key={event.id} className="roster-line-card">
                <div className="session-main">
                  <strong>{eventLabel(event.eventType)}</strong>
                  <span className="muted">{formatUtcTimestamp(event.createdAt)}</span>
                </div>
                {event.reason ? <p className="muted">Reason: {event.reason}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
