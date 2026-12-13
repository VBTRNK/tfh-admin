import Link from "next/link";
import { AdminShell } from "@/components/admin-shell";
import { CreateSessionForm } from "@/components/create-session-form";
import { NotConfigured } from "@/components/not-configured";
import { requireAdminPage } from "@/lib/auth/gate";
import { formatEuros, formatSessionDate, formatSessionTotal, todayInTimeZone } from "@/lib/format";

type SessionRow = {
  id: string;
  session_date: string;
  day_type: string;
  fee_cents: number;
  capacity: number;
  capacity_provisional: boolean;
  status: string;
};

type SessionSummaryRow = SessionRow & {
  roster_version: number;
  confirmed_count: number;
  waitlisted_count: number;
  withdrawn_count: number;
  net_charges_cents: number;
};

type SettingsRow = {
  default_fee_cents: number;
  monday_capacity: number;
  friday_capacity: number;
  friday_capacity_provisional: boolean;
  timezone: string;
};

const FALLBACK_SETTINGS: SettingsRow = {
  default_fee_cents: 300,
  monday_capacity: 18,
  friday_capacity: 30,
  friday_capacity_provisional: true,
  timezone: "Europe/Amsterdam",
};

function dayLabel(dayType: string): string {
  if (dayType === "monday") return "Monday";
  if (dayType === "friday") return "Friday";
  return "Other";
}

function statusLabel(status: string): string {
  if (status === "draft") return "Draft";
  if (status === "confirmed") return "Confirmed";
  if (status === "cancelled") return "Cancelled";
  return status;
}

export default async function SessionsPage() {
  const ctx = await requireAdminPage();
  if (!ctx) {
    return <NotConfigured />;
  }

  const [{ data: settingsData }, { data: summaryData, error: summaryError }] = await Promise.all([
    ctx.supabase
      .schema("tfh_admin")
      .from("settings")
      .select(
        "default_fee_cents, monday_capacity, friday_capacity, friday_capacity_provisional, timezone",
      )
      .maybeSingle<SettingsRow>(),
    ctx.supabase
      .schema("tfh_admin")
      .rpc("list_sessions_summary", { p_limit: 100 })
      .returns<SessionSummaryRow[]>(),
  ]);

  const settings = settingsData ?? FALLBACK_SETTINGS;
  const defaultDate = todayInTimeZone(settings.timezone);

  let sessions: SessionSummaryRow[] = [];
  let rosterStatsAvailable = false;
  let sessionsError = false;

  if (!summaryError && Array.isArray(summaryData)) {
    sessions = summaryData;
    rosterStatsAvailable = true;
  } else {
    // Degrade gracefully if Migration 2 (`list_sessions_summary`) is not yet applied.
    const { data: fallbackSessions, error: fallbackError } = await ctx.supabase
      .schema("tfh_admin")
      .from("sessions")
      .select("id, session_date, day_type, fee_cents, capacity, capacity_provisional, status")
      .order("session_date", { ascending: false })
      .limit(100)
      .returns<SessionRow[]>();

    if (fallbackError) {
      sessionsError = true;
    } else {
      sessions = (fallbackSessions ?? []).map((s) => ({
        ...s,
        roster_version: 0,
        confirmed_count: 0,
        waitlisted_count: 0,
        withdrawn_count: 0,
        net_charges_cents: 0,
      }));
    }
  }

  return (
    <AdminShell current="sessions">
      <h1>Sessions</h1>

      <section className="section" aria-labelledby="recent-sessions">
        <h2 id="recent-sessions" className="visually-hidden">
          Recent sessions
        </h2>
        {sessionsError ? (
          <p role="alert" className="msg-error">
            Could not load sessions.
          </p>
        ) : sessions.length === 0 ? (
          <p className="muted">No sessions yet.</p>
        ) : (
          <ul className="list" aria-labelledby="recent-sessions">
            {sessions.map((session) => {
              const toConfirm = session.status === "draft" && session.session_date <= defaultDate;
              const hasRoster = rosterStatsAvailable && session.roster_version > 0;
              return (
                <li key={session.id} className="row session-row">
                  <Link href={`/sessions/${session.id}`} className="row-link">
                    <span className="row-main">
                      <time dateTime={session.session_date} className="row-title">
                        {formatSessionDate(session.session_date)}
                      </time>
                      {toConfirm ? (
                        <span className="marker marker-warn">Roster to confirm</span>
                      ) : (
                        <span className="row-meta">{statusLabel(session.status)}</span>
                      )}
                    </span>
                    <span className="row-meta">
                      {hasRoster ? (
                        <>
                          {session.confirmed_count} confirmed
                          {session.waitlisted_count > 0
                            ? ` · ${session.waitlisted_count} waitlisted`
                            : ""}
                          {" · "}
                          <span className="amount">
                            {formatSessionTotal(session.net_charges_cents)}
                          </span>
                        </>
                      ) : (
                        <>
                          {dayLabel(session.day_type)} · capacity {session.capacity}
                          {session.capacity_provisional ? " (provisional)" : ""} ·{" "}
                          <span className="amount">{formatEuros(session.fee_cents)}</span> fee
                        </>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <CreateSessionForm
        defaultDate={defaultDate}
        defaultFeeCents={settings.default_fee_cents}
        mondayCapacity={settings.monday_capacity}
        fridayCapacity={settings.friday_capacity}
        fridayProvisional={settings.friday_capacity_provisional}
        startOpen={!sessionsError && sessions.length === 0}
      />
    </AdminShell>
  );
}
