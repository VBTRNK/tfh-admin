import Link from "next/link";
import { AdminShell } from "@/components/admin-shell";
import { CreateSessionForm } from "@/components/create-session-form";
import { NotConfigured } from "@/components/not-configured";
import { requireAdminPage } from "@/lib/auth/gate";
import { formatEuros, todayInTimeZone } from "@/lib/format";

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

      <CreateSessionForm
        defaultDate={defaultDate}
        defaultFeeCents={settings.default_fee_cents}
        mondayCapacity={settings.monday_capacity}
        fridayCapacity={settings.friday_capacity}
        fridayProvisional={settings.friday_capacity_provisional}
      />

      <section className="stack">
        <h2>Recent sessions</h2>
        {sessionsError ? (
          <p role="alert" className="msg-error">
            Could not load sessions.
          </p>
        ) : sessions.length === 0 ? (
          <p className="muted">No sessions yet.</p>
        ) : (
          <ul className="session-list">
            {sessions.map((session) => (
              <li key={session.id} className="card session-item">
                <div className="session-main">
                  <Link href={`/sessions/${session.id}`} className="session-link">
                    <strong>{session.session_date}</strong>
                  </Link>
                  <span className="muted">{dayLabel(session.day_type)}</span>
                  <span className="badge">{session.status}</span>
                </div>
                <div className="session-meta">
                  <span>Fee: {formatEuros(session.fee_cents)}</span>
                  <span>
                    Capacity: {session.capacity}
                    {session.capacity_provisional ? " (provisional)" : ""}
                  </span>
                  {rosterStatsAvailable ? (
                    <>
                      <span>Confirmed: {session.confirmed_count}</span>
                      {session.waitlisted_count > 0 ? (
                        <span>Waitlisted: {session.waitlisted_count}</span>
                      ) : null}
                      <span>Net charges: {formatEuros(session.net_charges_cents)}</span>
                    </>
                  ) : null}
                </div>
                <div className="session-actions">
                  <Link href={`/sessions/${session.id}`} className="button-secondary link-button">
                    Open roster
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AdminShell>
  );
}
