import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readLocalSupabaseEnv, type LocalSupabaseEnv } from "../helpers/local-supabase";

type RestResponse = {
  status: number;
  body: unknown;
};

async function restCall(
  apiUrl: string,
  path: string,
  {
    method = "GET",
    apiKey,
    bearer,
    body,
  }: { method?: string; apiKey: string; bearer?: string; body?: unknown },
): Promise<RestResponse> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    "Accept-Profile": "tfh_admin",
    "Content-Profile": "tfh_admin",
    Accept: "application/json",
  };
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${apiUrl}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep raw text when PostgREST returns non-JSON.
  }
  return { status: res.status, body: parsed };
}

async function createAuthUser(
  adminClient: ReturnType<typeof createClient>,
  email: string,
  password: string,
  userMetadata: Record<string, unknown> = {},
): Promise<string> {
  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: userMetadata,
  });
  if (error || !data.user) {
    throw new Error(`Could not create fixture user ${email}: ${error?.message ?? "unknown"}`);
  }
  return data.user.id;
}

async function signInAndGetToken(apiUrl: string, anonKey: string, email: string, password: string) {
  const client = createClient(apiUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session?.access_token) {
    throw new Error(`Could not sign in fixture user ${email}: ${error?.message ?? "unknown"}`);
  }
  return data.session.access_token;
}

const TABLES = [
  "admins",
  "settings",
  "sessions",
  "players",
  "player_aliases",
  "registrations",
  "ledger_entries",
  "audit_events",
];
const OPERATIONAL_TABLES = [
  "settings",
  "sessions",
  "players",
  "player_aliases",
  "registrations",
  "ledger_entries",
  "audit_events",
];

async function pickUnusedPastMonday(pg: PgClient): Promise<string> {
  const { rows } = await pg.query<{ min_date: string | null }>(
    "select to_char(min(session_date), 'YYYY-MM-DD') as min_date from tfh_admin.sessions where session_date < date '2023-01-01'",
  );
  const base = rows[0]?.min_date
    ? new Date(`${rows[0].min_date}T00:00:00Z`)
    : new Date("2022-11-14T00:00:00Z");
  base.setUTCDate(base.getUTCDate() - 7);
  while (base.getUTCDay() !== 1) {
    base.setUTCDate(base.getUTCDate() - 1);
  }
  return base.toISOString().slice(0, 10);
}

describe("Direct Data API & RPC security probes (A01, A02, A03, A24)", () => {
  const runSuffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const password = "Fixture-Strong-Password-2026!";

  let env: LocalSupabaseEnv;
  let pg: PgClient;
  let authAdmin: ReturnType<typeof createClient>;

  const createdUserIds: string[] = [];
  let adminUserId = "";
  let nonAdminUserId = "";
  let otherToolUserId = "";
  let revokedUserId = "";

  let adminToken = "";
  let nonAdminToken = "";
  let otherToolToken = "";
  let revokedLiveToken = "";

  let seededPlayerId = "";
  let seededAliasId = "";
  let seededSessionId = "";
  let seededRegistrationId = "";
  let seededLedgerId = "";

  beforeAll(async () => {
    env = readLocalSupabaseEnv();
    pg = new PgClient({ connectionString: env.dbUrl });
    await pg.connect();

    authAdmin = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const adminEmail = `tfh-admin-${runSuffix}@example.test`;
    const nonAdminEmail = `tfh-nonadmin-${runSuffix}@example.test`;
    const otherToolEmail = `flut-member-${runSuffix}@example.test`;
    const revokedEmail = `tfh-revoked-${runSuffix}@example.test`;

    adminUserId = await createAuthUser(authAdmin, adminEmail, password);
    nonAdminUserId = await createAuthUser(authAdmin, nonAdminEmail, password);
    otherToolUserId = await createAuthUser(authAdmin, otherToolEmail, password, {
      tool: "flut_other_tool",
    });
    revokedUserId = await createAuthUser(authAdmin, revokedEmail, password);
    createdUserIds.push(adminUserId, nonAdminUserId, otherToolUserId, revokedUserId);

    await pg.query("select tfh_admin.grant_admin($1, $2)", [
      adminUserId,
      "integration fixture active admin",
    ]);
    await pg.query("select tfh_admin.grant_admin($1, $2)", [
      revokedUserId,
      "integration fixture revoked admin",
    ]);

    adminToken = await signInAndGetToken(env.apiUrl, env.anonKey, adminEmail, password);
    nonAdminToken = await signInAndGetToken(env.apiUrl, env.anonKey, nonAdminEmail, password);
    otherToolToken = await signInAndGetToken(env.apiUrl, env.anonKey, otherToolEmail, password);
    // Obtain a LIVE token BEFORE revoking the grant.
    revokedLiveToken = await signInAndGetToken(env.apiUrl, env.anonKey, revokedEmail, password);

    await pg.query("select tfh_admin.revoke_admin($1, $2)", [
      revokedUserId,
      "revoked while token still live",
    ]);

    // Seed private made-up rows through the granted admin RPCs so denials cannot pass on empty tables.
    const unusedMonday = await pickUnusedPastMonday(pg);
    const sessionRes = await restCall(env.apiUrl, "rpc/create_session", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_session_date: unusedMonday },
    });
    expect(sessionRes.status).toBe(200);
    seededSessionId = (sessionRes.body as { id: string }).id;

    const playerRes = await restCall(env.apiUrl, "rpc/create_player", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_display_name: `Mila Vermeer ${runSuffix}` },
    });
    expect(playerRes.status).toBe(200);
    seededPlayerId = (playerRes.body as { id: string }).id;

    const aliasRes = await restCall(env.apiUrl, "rpc/add_player_alias", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_player_id: seededPlayerId, p_alias: `Mila V ${runSuffix}` },
    });
    expect(aliasRes.status).toBe(200);
    seededAliasId = (aliasRes.body as { id: string }).id;

    const confirmRes = await restCall(env.apiUrl, "rpc/confirm_roster", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: {
        p_session_id: seededSessionId,
        p_operation_id: crypto.randomUUID(),
        p_entries: [{ player_id: seededPlayerId, status: "confirmed" }],
        p_expected_roster_version: 0,
      },
    });
    expect(confirmRes.status).toBe(200);

    const regRows = await pg.query<{ id: string }>(
      "select id from tfh_admin.registrations where session_id = $1 and player_id = $2",
      [seededSessionId, seededPlayerId],
    );
    seededRegistrationId = regRows.rows[0].id;

    const ledgerRows = await pg.query<{ id: string }>(
      "select id from tfh_admin.ledger_entries where registration_id = $1 limit 1",
      [seededRegistrationId],
    );
    seededLedgerId = ledgerRows.rows[0].id;
  });

  afterAll(async () => {
    if (pg) {
      // Remove temporary admin grants; append-only ledger_entries and their
      // referenced session/player rows stay immutable in the local dev DB.
      if (createdUserIds.length > 0) {
        await pg.query("delete from tfh_admin.admins where user_id = any($1::uuid[])", [
          createdUserIds,
        ]);
      }
      await pg.end();
    }
    if (authAdmin) {
      for (const userId of createdUserIds) {
        await authAdmin.auth.admin.deleteUser(userId);
      }
    }
  });

  it("A01 positive control: granted admin reads seeded rows and cannot read admins directly", async () => {
    const isAdmin = await restCall(env.apiUrl, "rpc/is_admin", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
    });
    expect(isAdmin.status).toBe(200);
    expect(isAdmin.body).toBe(true);

    const myAccess = await restCall(env.apiUrl, "rpc/my_access", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
    });
    expect(myAccess.status).toBe(200);
    expect((myAccess.body as { status: string; granted: boolean }).granted).toBe(true);

    for (const table of OPERATIONAL_TABLES) {
      const res = await restCall(env.apiUrl, `${table}?select=*`, {
        apiKey: env.anonKey,
        bearer: adminToken,
      });
      expect(res.status, `admin SELECT on ${table}`).toBe(200);
      expect(Array.isArray(res.body) && res.body.length > 0, `seeded rows in ${table}`).toBe(true);
    }

    // Even an active admin cannot read tfh_admin.admins directly.
    const adminsRead = await restCall(env.apiUrl, "admins?select=*", {
      apiKey: env.anonKey,
      bearer: adminToken,
    });
    expect(adminsRead.status).toBeGreaterThanOrEqual(400);

    // Active admin can call list_sessions_summary.
    const summaryRes = await restCall(env.apiUrl, "rpc/list_sessions_summary", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_limit: 50 },
    });
    expect(summaryRes.status).toBe(200);
    expect(Array.isArray(summaryRes.body) && summaryRes.body.length > 0).toBe(true);
  });

  it("A02/A24: active admin cannot write directly to any table via PostgREST", async () => {
    const writeTargets: { table: string; filter: string; payload: Record<string, unknown> }[] = [
      {
        table: "admins",
        filter: `user_id=eq.${adminUserId}`,
        payload: { grant_reason: "tampered direct write" },
      },
      {
        table: "settings",
        filter: "id=eq.true",
        payload: { default_fee_cents: 999 },
      },
      {
        table: "sessions",
        filter: `id=eq.${seededSessionId}`,
        payload: { fee_cents: 999 },
      },
      {
        table: "players",
        filter: `id=eq.${seededPlayerId}`,
        payload: { display_name: "Tampered Direct Write" },
      },
      {
        table: "player_aliases",
        filter: `id=eq.${seededAliasId}`,
        payload: { alias: "Tampered Alias" },
      },
      {
        table: "registrations",
        filter: `id=eq.${seededRegistrationId}`,
        payload: { status: "withdrawn" },
      },
      {
        table: "ledger_entries",
        filter: `id=eq.${seededLedgerId}`,
        payload: { amount_cents: -1 },
      },
      {
        table: "audit_events",
        filter: "id=not.is.null",
        payload: { reason: "tampered audit" },
      },
    ];

    for (const target of writeTargets) {
      const postRes = await restCall(env.apiUrl, target.table, {
        method: "POST",
        apiKey: env.anonKey,
        bearer: adminToken,
        body: target.payload,
      });
      expect(postRes.status, `direct POST on ${target.table}`).toBeGreaterThanOrEqual(400);

      const patchRes = await restCall(env.apiUrl, `${target.table}?${target.filter}`, {
        method: "PATCH",
        apiKey: env.anonKey,
        bearer: adminToken,
        body: target.payload,
      });
      expect(patchRes.status, `direct PATCH on ${target.table}`).toBeGreaterThanOrEqual(400);

      const delRes = await restCall(env.apiUrl, `${target.table}?${target.filter}`, {
        method: "DELETE",
        apiKey: env.anonKey,
        bearer: adminToken,
      });
      expect(delRes.status, `direct DELETE on ${target.table}`).toBeGreaterThanOrEqual(400);
    }

    // Confirm default settings were not altered.
    const { rows } = await pg.query(
      "select default_fee_cents from tfh_admin.settings where id = true",
    );
    expect(rows[0].default_fee_cents).toBe(300);
  });

  it("A03: active admin cannot call grant_admin or revoke_admin", async () => {
    const grantRes = await restCall(env.apiUrl, "rpc/grant_admin", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_user_id: nonAdminUserId, p_reason: "escalate attempt" },
    });
    expect(grantRes.status).toBeGreaterThanOrEqual(400);

    const revokeRes = await restCall(env.apiUrl, "rpc/revoke_admin", {
      method: "POST",
      apiKey: env.anonKey,
      bearer: adminToken,
      body: { p_user_id: adminUserId, p_reason: "revoke attempt" },
    });
    expect(revokeRes.status).toBeGreaterThanOrEqual(400);

    const { rows } = await pg.query(
      "select count(*)::int as c from tfh_admin.admins where user_id = $1",
      [nonAdminUserId],
    );
    expect(rows[0].c).toBe(0);
  });

  it("A02/A24: anonymous and service_role are denied every table and every RPC (including is_admin and my_access)", async () => {
    const privilegedOrAnon = [
      { label: "anon", apiKey: env.anonKey, bearer: undefined },
      { label: "service_role", apiKey: env.serviceRoleKey, bearer: env.serviceRoleKey },
    ];

    for (const actor of privilegedOrAnon) {
      for (const table of TABLES) {
        const readRes = await restCall(env.apiUrl, `${table}?select=*`, {
          apiKey: actor.apiKey,
          bearer: actor.bearer,
        });
        expect(readRes.status, `${actor.label} GET ${table}`).toBeGreaterThanOrEqual(400);

        const writeRes = await restCall(env.apiUrl, table, {
          method: "POST",
          apiKey: actor.apiKey,
          bearer: actor.bearer,
          body: {},
        });
        expect(writeRes.status, `${actor.label} POST ${table}`).toBeGreaterThanOrEqual(400);
      }

      for (const rpc of [
        { name: "is_admin", body: {} },
        { name: "my_access", body: {} },
        { name: "create_session", body: { p_session_date: "2026-12-21" } },
        { name: "create_player", body: { p_display_name: "Denied Player" } },
        { name: "rename_player", body: { p_player_id: seededPlayerId, p_display_name: "Hacked" } },
        {
          name: "add_player_alias",
          body: { p_player_id: seededPlayerId, p_alias: "Denied Alias" },
        },
        { name: "remove_player_alias", body: { p_alias_id: seededAliasId } },
        {
          name: "update_settings",
          body: {
            p_default_fee_cents: 999,
            p_monday_capacity: 18,
            p_friday_capacity: 30,
            p_friday_capacity_provisional: true,
            p_timezone: "Europe/Amsterdam",
            p_payment_url: null,
          },
        },
        {
          name: "confirm_roster",
          body: {
            p_session_id: seededSessionId,
            p_operation_id: crypto.randomUUID(),
            p_entries: [{ player_id: seededPlayerId, status: "confirmed" }],
            p_expected_roster_version: 0,
          },
        },
        {
          name: "correct_registration",
          body: {
            p_session_id: seededSessionId,
            p_player_id: seededPlayerId,
            p_status: "withdrawn",
            p_reason: "Unauthorized attempt",
            p_operation_id: crypto.randomUUID(),
          },
        },
        { name: "list_sessions_summary", body: { p_limit: 10 } },
        { name: "grant_admin", body: { p_user_id: nonAdminUserId, p_reason: "bypass attempt" } },
        { name: "revoke_admin", body: { p_user_id: adminUserId, p_reason: "bypass attempt" } },
      ]) {
        const res = await restCall(env.apiUrl, `rpc/${rpc.name}`, {
          method: "POST",
          apiKey: actor.apiKey,
          bearer: actor.bearer,
          body: rpc.body,
        });
        expect(res.status, `${actor.label} RPC ${rpc.name}`).toBeGreaterThanOrEqual(400);
      }
    }
  });

  it("A02/A24: non-admin, another tool's user, and a revoked admin with a live token get zero rows and zero effects", async () => {
    const deniedUsers = [
      { label: "non-admin", token: nonAdminToken, expectedStatus: "none" },
      { label: "other-tool-user", token: otherToolToken, expectedStatus: "none" },
      { label: "revoked-live-token", token: revokedLiveToken, expectedStatus: "revoked" },
    ];

    for (const actor of deniedUsers) {
      // Expected, not leaks (S0 N6): is_admin() -> false, my_access() -> own status only.
      const isAdminRes = await restCall(env.apiUrl, "rpc/is_admin", {
        method: "POST",
        apiKey: env.anonKey,
        bearer: actor.token,
      });
      expect(isAdminRes.status, `${actor.label} is_admin`).toBe(200);
      expect(isAdminRes.body).toBe(false);

      const accessRes = await restCall(env.apiUrl, "rpc/my_access", {
        method: "POST",
        apiKey: env.anonKey,
        bearer: actor.token,
      });
      expect(accessRes.status, `${actor.label} my_access`).toBe(200);
      expect((accessRes.body as { granted: boolean; status: string }).granted).toBe(false);
      expect((accessRes.body as { granted: boolean; status: string }).status).toBe(
        actor.expectedStatus,
      );

      // Direct table reads return zero rows (or 403 on admins).
      for (const table of OPERATIONAL_TABLES) {
        const readRes = await restCall(env.apiUrl, `${table}?select=*`, {
          apiKey: env.anonKey,
          bearer: actor.token,
        });
        expect(readRes.status, `${actor.label} GET ${table}`).toBe(200);
        expect(readRes.body, `${actor.label} sees 0 rows in ${table}`).toEqual([]);
      }
      const adminsRes = await restCall(env.apiUrl, "admins?select=*", {
        apiKey: env.anonKey,
        bearer: actor.token,
      });
      expect(adminsRes.status, `${actor.label} GET admins`).toBeGreaterThanOrEqual(400);

      // Every operational and grant RPC is denied.
      for (const rpc of [
        { name: "create_session", body: { p_session_date: "2026-12-25" } },
        { name: "create_player", body: { p_display_name: `Denied ${actor.label}` } },
        {
          name: "rename_player",
          body: { p_player_id: seededPlayerId, p_display_name: "Tampered" },
        },
        {
          name: "add_player_alias",
          body: { p_player_id: seededPlayerId, p_alias: `Bad ${actor.label}` },
        },
        { name: "remove_player_alias", body: { p_alias_id: seededAliasId } },
        {
          name: "update_settings",
          body: {
            p_default_fee_cents: 999,
            p_monday_capacity: 18,
            p_friday_capacity: 30,
            p_friday_capacity_provisional: true,
            p_timezone: "Europe/Amsterdam",
            p_payment_url: null,
          },
        },
        {
          name: "confirm_roster",
          body: {
            p_session_id: seededSessionId,
            p_operation_id: crypto.randomUUID(),
            p_entries: [{ player_id: seededPlayerId, status: "confirmed" }],
            p_expected_roster_version: 0,
          },
        },
        {
          name: "correct_registration",
          body: {
            p_session_id: seededSessionId,
            p_player_id: seededPlayerId,
            p_status: "withdrawn",
            p_reason: "Unauthorized removal",
            p_operation_id: crypto.randomUUID(),
          },
        },
        { name: "list_sessions_summary", body: { p_limit: 10 } },
        { name: "grant_admin", body: { p_user_id: nonAdminUserId, p_reason: "escalate" } },
        { name: "revoke_admin", body: { p_user_id: adminUserId, p_reason: "escalate" } },
      ]) {
        const res = await restCall(env.apiUrl, `rpc/${rpc.name}`, {
          method: "POST",
          apiKey: env.anonKey,
          bearer: actor.token,
          body: rpc.body,
        });
        expect(res.status, `${actor.label} RPC ${rpc.name}`).toBeGreaterThanOrEqual(400);
      }
    }

    // Confirm seeded data was untouched by every denied probe.
    const { rows: playerRows } = await pg.query(
      "select display_name from tfh_admin.players where id = $1",
      [seededPlayerId],
    );
    expect(playerRows[0].display_name).toBe(`Mila Vermeer ${runSuffix}`);

    const { rows: aliasRows } = await pg.query(
      "select count(*)::int as c from tfh_admin.player_aliases where id = $1",
      [seededAliasId],
    );
    expect(aliasRows[0].c).toBe(1);
  });
});
