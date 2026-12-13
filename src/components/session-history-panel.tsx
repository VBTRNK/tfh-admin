import { formatSessionTotal, formatUtcTimestamp } from "@/lib/format";
import type { TimelineEntry } from "@/lib/history";

const LATEST = 10;
const EXPANDED_MAX_LINES = 3;

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const meta = [
    formatUtcTimestamp(entry.createdAt),
    entry.sessionTotalCents !== null ? formatSessionTotal(entry.sessionTotalCents) : null,
    entry.byOtherAdmin ? "by another admin" : null,
  ].filter(Boolean);

  return (
    <li className="row">
      <div className="row-main">
        <strong>{entry.title}</strong>{" "}
        {entry.summary ? <span className="stat-line">· {entry.summary}</span> : null}{" "}
        {entry.reason ? <span>· {entry.reason}</span> : null}
      </div>
      <div className="row-meta row-note">{meta.join(" · ")}</div>
      {entry.lines.length > 0 && entry.lines.length <= EXPANDED_MAX_LINES ? (
        <ul className="sub-list row-note">
          {entry.lines.map((line) => (
            <li key={line.id}>
              <span>{line.name}</span>
              <span className="amount">{line.amountText}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {entry.lines.length > EXPANDED_MAX_LINES ? (
        <details className="disclosure row-note">
          <summary>{entry.lines.length} players</summary>
          <ul className="sub-list">
            {entry.lines.map((line) => (
              <li key={line.id}>
                <span>{line.name}</span>
                <span className="amount">{line.amountText}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

export function SessionHistoryPanel({ timeline }: { timeline: TimelineEntry[] }) {
  const latest = timeline.slice(0, LATEST);
  const older = timeline.slice(LATEST);

  return (
    <section className="section" aria-labelledby="history-heading">
      <h2 id="history-heading">History</h2>
      {timeline.length === 0 ? (
        <p className="muted">No history recorded yet.</p>
      ) : (
        <ul className="list" aria-labelledby="history-heading">
          {latest.map((entry) => (
            <TimelineRow key={entry.key} entry={entry} />
          ))}
        </ul>
      )}
      {older.length > 0 ? (
        <details className="disclosure">
          <summary>Older history ({older.length})</summary>
          <ul className="list">
            {older.map((entry) => (
              <TimelineRow key={entry.key} entry={entry} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
