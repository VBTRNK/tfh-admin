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

  const [{ data: settingsData }, { data: sessionsData, error: sessionsError }] = await Promise.all([
    ctx.supabase
      .schema("tfh_admin")
      .from("settings")
      .select(
        "default_fee_cents, monday_capacity, friday_capacity, friday_capacity_provisional, timezone",
      )
      .maybeSingle<SettingsRow>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("sessions")
      .select("id, session_date, day_type, fee_cents, capacity, capacity_provisional, status")
      .order("session_date", { ascending: false })
      .limit(100)
      .returns<SessionRow[]>(),
  ]);

  const settings = settingsData ?? FALLBACK_SETTINGS;
  const sessions = sessionsData ?? [];
  const defaultDate = todayInTimeZone(settings.timezone);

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
                  <strong>{session.session_date}</strong>
                  <span className="muted">{dayLabel(session.day_type)}</span>
                  <span className="badge">{session.status}</span>
                </div>
                <div className="session-meta">
                  <span>Fee: {formatEuros(session.fee_cents)}</span>
                  <span>
                    Capacity: {session.capacity}
                    {session.capacity_provisional ? " (provisional)" : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AdminShell>
  );
}
