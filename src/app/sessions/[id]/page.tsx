import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminShell } from "@/components/admin-shell";
import { NotConfigured } from "@/components/not-configured";
import { RosterImportPanel } from "@/components/roster-import-panel";
import {
  SessionHistoryPanel,
  type SessionAuditHistoryItem,
  type SessionLedgerHistoryItem,
} from "@/components/session-history-panel";
import { SessionRosterPanel } from "@/components/session-roster-panel";
import { requireAdminPage } from "@/lib/auth/gate";
import { formatEuros, todayInTimeZone } from "@/lib/format";
import type { ExistingRegistration, RegistrationStatus } from "@/lib/roster/diff";
import type { DirectoryAlias, DirectoryPlayer } from "@/lib/roster/parser";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SessionRow = {
  id: string;
  session_date: string;
  day_type: string;
  fee_cents: number;
  capacity: number;
  capacity_provisional: boolean;
  status: "draft" | "confirmed" | "cancelled";
  roster_version?: number;
};

type SettingsTimezoneRow = {
  timezone: string;
};

type PlayerRow = {
  id: string;
  display_name: string;
  normalized_name: string;
  active: boolean;
};

type AliasRow = {
  id: string;
  player_id: string;
  alias: string;
  normalized_alias: string;
};

type RegistrationRow = {
  id: string;
  player_id: string;
  status: RegistrationStatus;
  waitlist_position: number | null;
};

type LedgerRow = {
  id: string;
  player_id: string;
  registration_id: string | null;
  entry_type: string;
  amount_cents: number;
  reversal_of_id: string | null;
  note: string | null;
  created_at: string;
  created_by: string;
};

type AuditRow = {
  id: string;
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

function dayLabel(dayType: string): string {
  if (dayType === "monday") return "Monday";
  if (dayType === "friday") return "Friday";
  return "Other";
}

export default async function SessionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdminPage();
  if (!ctx) {
    return <NotConfigured />;
  }

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    notFound();
  }

  const { data: sessionWithVersion, error: sessionWithVersionError } = await ctx.supabase
    .schema("tfh_admin")
    .from("sessions")
    .select(
      "id, session_date, day_type, fee_cents, capacity, capacity_provisional, status, roster_version",
    )
    .eq("id", id)
    .maybeSingle<SessionRow>();

  let session = sessionWithVersion;
  if (sessionWithVersionError) {
    // Graceful degradation before Migration 2 adds `roster_version`.
    const { data: fallbackSession, error: fallbackError } = await ctx.supabase
      .schema("tfh_admin")
      .from("sessions")
      .select("id, session_date, day_type, fee_cents, capacity, capacity_provisional, status")
      .eq("id", id)
      .maybeSingle<SessionRow>();
    if (fallbackError || !fallbackSession) {
      notFound();
    }
    session = fallbackSession;
  }

  if (!session) {
    notFound();
  }

  const [
    { data: settingsData },
    { data: playersData },
    { data: aliasesData },
    { data: regsData, error: regsError },
    { data: ledgerData, error: ledgerError },
    { data: sessionAuditData },
  ] = await Promise.all([
    ctx.supabase
      .schema("tfh_admin")
      .from("settings")
      .select("timezone")
      .maybeSingle<SettingsTimezoneRow>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("players")
      .select("id, display_name, normalized_name, active")
      .order("display_name", { ascending: true })
      .returns<PlayerRow[]>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("player_aliases")
      .select("id, player_id, alias, normalized_alias")
      .order("alias", { ascending: true })
      .returns<AliasRow[]>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("registrations")
      .select("id, player_id, status, waitlist_position")
      .eq("session_id", session.id)
      .returns<RegistrationRow[]>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("ledger_entries")
      .select(
        "id, player_id, registration_id, entry_type, amount_cents, reversal_of_id, note, created_at, created_by",
      )
      .eq("session_id", session.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .returns<LedgerRow[]>(),
    ctx.supabase
      .schema("tfh_admin")
      .from("audit_events")
      .select("id, event_type, entity_type, entity_id, reason, details, created_at")
      .eq("entity_type", "session")
      .eq("entity_id", session.id)
      .order("created_at", { ascending: false })
      .limit(100)
      .returns<AuditRow[]>(),
  ]);

  const sessionTimezone = settingsData?.timezone || "Europe/Amsterdam";
  const todayInSessionTz = todayInTimeZone(sessionTimezone);
  const rosterTablesUnavailable = Boolean(regsError || ledgerError || sessionWithVersionError);

  const players: DirectoryPlayer[] = (playersData ?? []).map((p) => ({
    id: p.id,
    displayName: p.display_name,
    normalizedName: p.normalized_name,
    active: p.active,
  }));

  const aliases: DirectoryAlias[] = (aliasesData ?? []).map((a) => ({
    id: a.id,
    playerId: a.player_id,
    alias: a.alias,
    normalizedAlias: a.normalized_alias,
  }));

  const playerNameById = new Map<string, string>();
  for (const p of players) {
    playerNameById.set(p.id, p.displayName);
  }

  const rawRegs = regsData ?? [];
  const rawLedger = ledgerData ?? [];

  // Load audit events attached to registrations of this session as well.
  let regAuditRows: AuditRow[] = [];
  if (!rosterTablesUnavailable && rawRegs.length > 0) {
    const { data: regAudits } = await ctx.supabase
      .schema("tfh_admin")
      .from("audit_events")
      .select("id, event_type, entity_type, entity_id, reason, details, created_at")
      .eq("entity_type", "registration")
      .in(
        "entity_id",
        rawRegs.map((r) => r.id),
      )
      .order("created_at", { ascending: false })
      .limit(100)
      .returns<AuditRow[]>();
    regAuditRows = regAudits ?? [];
  }

  // Determine which charges have been reversed.
  const reversedChargeIds = new Set<string>();
  for (const entry of rawLedger) {
    if (entry.reversal_of_id) {
      reversedChargeIds.add(entry.reversal_of_id);
    }
  }

  const activeChargeByReg = new Map<string, number>();
  let netChargesCents = 0;

  for (const entry of rawLedger) {
    if (entry.entry_type === "charge" || entry.entry_type === "charge_reversal") {
      netChargesCents -= entry.amount_cents;
    }
    if (
      entry.entry_type === "charge" &&
      entry.registration_id &&
      !reversedChargeIds.has(entry.id)
    ) {
      activeChargeByReg.set(entry.registration_id, -entry.amount_cents);
    }
  }

  const existingRegistrations: ExistingRegistration[] = rawRegs.map((r) => {
    const activeChargeCents = activeChargeByReg.get(r.id) ?? 0;
    return {
      id: r.id,
      playerId: r.player_id,
      playerDisplayName: playerNameById.get(r.player_id) ?? "Unknown player",
      status: r.status,
      waitlistPosition: r.waitlist_position,
      hasActiveCharge: activeChargeCents > 0,
      activeChargeCents,
    };
  });

  const confirmedCount = existingRegistrations.filter((r) => r.status === "confirmed").length;
  const waitlistedCount = existingRegistrations.filter((r) => r.status === "waitlisted").length;
  const overCapacity = confirmedCount > session.capacity;

  const ledgerHistory: SessionLedgerHistoryItem[] = rawLedger.map((entry) => ({
    id: entry.id,
    playerDisplayName: playerNameById.get(entry.player_id) ?? "Unknown player",
    entryType: entry.entry_type,
    amountCents: entry.amount_cents,
    reversalOfId: entry.reversal_of_id,
    note: entry.note,
    createdAt: entry.created_at,
    createdBy: entry.created_by,
  }));

  const auditHistory: SessionAuditHistoryItem[] = [...(sessionAuditData ?? []), ...regAuditRows]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((event) => ({
      id: event.id,
      eventType: event.event_type,
      reason: event.reason,
      createdAt: event.created_at,
      details: event.details ?? {},
    }));

  return (
    <AdminShell current="sessions">
      <div>
        <Link href="/" className="button-link">
          ← All sessions
        </Link>
      </div>

      <section className="card stack">
        <div className="session-main">
          <h1>{session.session_date}</h1>
          <span className="muted">{dayLabel(session.day_type)}</span>
          <span className="badge">{session.status}</span>
        </div>

        <dl className="meta-list">
          <div>
            <dt>Fee</dt>
            <dd>{formatEuros(session.fee_cents)} per confirmed player</dd>
          </div>
          <div>
            <dt>Capacity</dt>
            <dd>
              {session.capacity}
              {session.capacity_provisional ? " (provisional)" : ""}
            </dd>
          </div>
          <div>
            <dt>Confirmed</dt>
            <dd>{confirmedCount}</dd>
          </div>
          <div>
            <dt>Waitlisted</dt>
            <dd>{waitlistedCount} (no charge)</dd>
          </div>
          <div>
            <dt>Net charges</dt>
            <dd>
              <strong>{formatEuros(netChargesCents)}</strong>
            </dd>
          </div>
        </dl>

        {overCapacity ? (
          <div role="status" className="banner-warning">
            <strong>Capacity warning:</strong> {confirmedCount} confirmed players exceeds the{" "}
            {session.capacity_provisional ? "provisional " : ""}capacity of {session.capacity}.
          </div>
        ) : null}
      </section>

      {rosterTablesUnavailable ? (
        <section className="card">
          <p role="alert" className="msg-error">
            Roster and ledger tables are not available yet. Apply the latest database migration
            before confirming rosters.
          </p>
        </section>
      ) : (
        <>
          <RosterImportPanel
            sessionId={session.id}
            sessionDate={session.session_date}
            sessionStatus={session.status}
            sessionFeeCents={session.fee_cents}
            sessionCapacity={session.capacity}
            sessionCapacityProvisional={session.capacity_provisional}
            rosterVersion={session.roster_version ?? 0}
            sessionTimezone={sessionTimezone}
            todayInSessionTz={todayInSessionTz}
            initialPlayers={players}
            initialAliases={aliases}
            existingRegistrations={existingRegistrations}
          />

          <SessionRosterPanel
            sessionId={session.id}
            sessionStatus={session.status}
            sessionFeeCents={session.fee_cents}
            registrations={existingRegistrations}
            players={players}
          />

          <SessionHistoryPanel
            ledgerEntries={ledgerHistory}
            auditEvents={auditHistory}
            currentUserId={ctx.user.id}
          />
        </>
      )}
    </AdminShell>
  );
}
