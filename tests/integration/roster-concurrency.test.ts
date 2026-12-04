import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readLocalSupabaseEnv, type LocalSupabaseEnv } from "../helpers/local-supabase";

type RpcResponse = {
  status: number;
  body: Record<string, unknown> | Record<string, unknown>[];
};

async function rpcCall(
  apiUrl: string,
  fnName: string,
  apiKey: string,
  bearer: string,
  body: Record<string, unknown>,
): Promise<RpcResponse> {
  const res = await fetch(`${apiUrl}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${bearer}`,
      "Accept-Profile": "tfh_admin",
      "Content-Profile": "tfh_admin",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, body: parsed };
}

async function pickUnusedPastDate(
  pg: PgClient,
  targetDayOfWeek: number,
  stepWeeks = 1,
): Promise<string> {
  const { rows } = await pg.query<{ min_date: string | null }>(
    "select to_char(min(session_date), 'YYYY-MM-DD') as min_date from tfh_admin.sessions where session_date < date '2023-01-01'",
  );
  const base = rows[0]?.min_date
    ? new Date(`${rows[0].min_date}T00:00:00Z`)
    : new Date("2022-10-03T00:00:00Z");
  base.setUTCDate(base.getUTCDate() - 7 * stepWeeks);
  while (base.getUTCDay() !== targetDayOfWeek) {
    base.setUTCDate(base.getUTCDate() - 1);
  }
  return base.toISOString().slice(0, 10);
}

async function getAmsterdamToday(pg: PgClient): Promise<string> {
  const { rows } = await pg.query<{ today: string }>(
    "select to_char((now() at time zone 'Europe/Amsterdam')::date, 'YYYY-MM-DD') as today",
  );
  return rows[0].today;
}

describe("Roster concurrency, stale previews, summary scale and date guards (A04, A06, A07, A08, A10, A11, A18)", () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const password = "Concurrency-Strong-Password-2026!";

  let env: LocalSupabaseEnv;
  let pg: PgClient;
  let authAdmin: ReturnType<typeof createClient>;
  let adminUserId = "";
  let adminToken = "";
  const playerIds: string[] = [];

  beforeAll(async () => {
    env = readLocalSupabaseEnv();
    pg = new PgClient({ connectionString: env.dbUrl });
    await pg.connect();

    authAdmin = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const email = `tfh-conc-${suffix}@example.test`;
    const created = await authAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) {
      throw new Error(`Could not create admin fixture: ${created.error?.message}`);
    }
    adminUserId = created.data.user.id;
    await pg.query("select tfh_admin.grant_admin($1, $2)", [
      adminUserId,
      "S3 concurrency integration fixture",
    ]);

    const authClient = createClient(env.apiUrl, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedIn = await authClient.auth.signInWithPassword({ email, password });
    if (signedIn.error || !signedIn.data.session?.access_token) {
      throw new Error(`Could not sign in fixture: ${signedIn.error?.message}`);
    }
    adminToken = signedIn.data.session.access_token;

    // Create 20 fictional players for concurrency, Friday and >1,000-row summary tests.
    for (let i = 1; i <= 20; i += 1) {
      const res = await rpcCall(env.apiUrl, "create_player", env.anonKey, adminToken, {
        p_display_name: `Conc Player ${String(i).padStart(2, "0")} ${suffix}`,
      });
      expect(res.status).toBe(200);
      playerIds.push(String((res.body as Record<string, unknown>).id));
    }
  });

  afterAll(async () => {
    if (pg) {
      await pg.query(
        `update tfh_admin.settings
         set default_fee_cents = 300,
             monday_capacity = 18,
             friday_capacity = 30,
             friday_capacity_provisional = true,
             timezone = 'Europe/Amsterdam',
             payment_url = null
         where id = true`,
      );
      if (adminUserId) {
        await pg.query("delete from tfh_admin.admins where user_id = $1", [adminUserId]);
      }
      await pg.end();
    }
    if (authAdmin && adminUserId) {
      await authAdmin.auth.admin.deleteUser(adminUserId);
    }
  });

  it("A06 (same operation_id): two concurrent confirm_roster connections produce exactly one set of charges", async () => {
    const monday = await pickUnusedPastDate(pg, 1, 1);
    const sessionRes = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
      p_session_date: monday,
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = String((sessionRes.body as Record<string, unknown>).id);

    const sharedOpId = crypto.randomUUID();
    const entries = [
      { player_id: playerIds[0], status: "confirmed" },
      { player_id: playerIds[1], status: "confirmed" },
      { player_id: playerIds[2], status: "waitlisted", waitlist_position: 1 },
    ];

    const [resA, resB] = await Promise.all([
      rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_operation_id: sharedOpId,
        p_entries: entries,
        p_expected_roster_version: 0,
      }),
      rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_operation_id: sharedOpId,
        p_entries: entries,
        p_expected_roster_version: 0,
      }),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const appliedFlags = [
      (resA.body as Record<string, unknown>).already_applied,
      (resB.body as Record<string, unknown>).already_applied,
    ].sort();
    expect(appliedFlags).toEqual([false, true]);

    const { rows: regRows } = await pg.query<{ count: number }>(
      "select count(*)::int as count from tfh_admin.registrations where session_id = $1",
      [sessionId],
    );
    expect(regRows[0].count).toBe(3);

    const { rows: ledgerRows } = await pg.query<{ count: number; total: number }>(
      "select count(*)::int as count, coalesce(sum(amount_cents), 0)::int as total from tfh_admin.ledger_entries where session_id = $1",
      [sessionId],
    );
    expect(ledgerRows[0]).toEqual({ count: 2, total: -600 });
  });

  it("A06 (distinct operation_ids): two concurrent confirm_roster connections serialize and reject the stale rival without duplicating charges", async () => {
    const monday = await pickUnusedPastDate(pg, 1, 2);
    const sessionRes = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
      p_session_date: monday,
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = String((sessionRes.body as Record<string, unknown>).id);

    const entries = playerIds.slice(0, 5).map((id) => ({ player_id: id, status: "confirmed" }));

    const [resA, resB] = await Promise.all([
      rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_operation_id: crypto.randomUUID(),
        p_entries: entries,
        p_expected_roster_version: 0,
      }),
      rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_operation_id: crypto.randomUUID(),
        p_entries: entries,
        p_expected_roster_version: 0,
      }),
    ]);

    // Exactly one succeeds (200) and the second hits optimistic version conflict (40001 -> 400/409).
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);

    const winner = resA.status === 200 ? resA : resB;
    const loser = resA.status === 200 ? resB : resA;
    expect((winner.body as Record<string, unknown>).charges_created).toBe(5);
    expect((loser.body as Record<string, unknown>).code).toBe("40001");

    const { rows: ledgerRows } = await pg.query<{ count: number; total: number }>(
      "select count(*)::int as count, coalesce(sum(amount_cents), 0)::int as total from tfh_admin.ledger_entries where session_id = $1",
      [sessionId],
    );
    expect(ledgerRows[0]).toEqual({ count: 5, total: -1500 });
  });

  it("Two-tab stale preview (RPC) leaves withdrawn player untouched and preserves exact operation_id replay safety", async () => {
    const monday = await pickUnusedPastDate(pg, 1, 3);
    const sessionRes = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
      p_session_date: monday,
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = String((sessionRes.body as Record<string, unknown>).id);

    const [aster, birch, clover] = [playerIds[0], playerIds[1], playerIds[2]];
    const initOpId = crypto.randomUUID();
    const initRes = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: initOpId,
      p_entries: [
        { player_id: aster, status: "confirmed" },
        { player_id: birch, status: "confirmed" },
        { player_id: clover, status: "confirmed" },
      ],
      p_expected_roster_version: 0,
    });
    expect(initRes.status).toBe(200);
    expect((initRes.body as Record<string, unknown>).roster_version).toBe(1);

    // Tab B withdraws Aster -> roster_version becomes 2.
    const tabBWithdraw = await rpcCall(
      env.apiUrl,
      "correct_registration",
      env.anonKey,
      adminToken,
      {
        p_session_id: sessionId,
        p_player_id: aster,
        p_status: "withdrawn",
        p_reason: "Aster withdrew in Tab B",
        p_operation_id: crypto.randomUUID(),
      },
    );
    expect(tabBWithdraw.status).toBe(200);
    expect((tabBWithdraw.body as Record<string, unknown>).roster_version).toBe(2);

    // Tab A applies its stale preview (built on roster_version=1) attempting to keep Aster and withdraw Birch.
    const tabAStale = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: crypto.randomUUID(),
      p_entries: [
        { player_id: aster, status: "confirmed" },
        { player_id: clover, status: "confirmed" },
        { player_id: birch, status: "withdrawn" },
      ],
      p_expected_roster_version: 1,
      p_reason: "Birch withdrew in Tab A",
    });
    expect(tabAStale.status).toBeGreaterThanOrEqual(400);
    expect((tabAStale.body as Record<string, unknown>).code).toBe("40001");

    // Verify Aster is still withdrawn, Birch is still confirmed, and only 4 ledger rows exist (3 initial charges + 1 Aster reversal).
    const { rows: regStates } = await pg.query<{ player_id: string; status: string }>(
      "select player_id, status from tfh_admin.registrations where session_id = $1",
      [sessionId],
    );
    const stateMap = new Map(regStates.map((r) => [r.player_id, r.status]));
    expect(stateMap.get(aster)).toBe("withdrawn");
    expect(stateMap.get(birch)).toBe("confirmed");
    expect(stateMap.get(clover)).toBe("confirmed");

    const { rows: ledgerCount } = await pg.query<{ count: number; net: number }>(
      "select count(*)::int as count, coalesce(-sum(amount_cents), 0)::int as net from tfh_admin.ledger_entries where session_id = $1",
      [sessionId],
    );
    expect(ledgerCount[0]).toEqual({ count: 4, net: 600 });

    // Exact replay of initOpId still returns already_applied: true with zero effect.
    const replay = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: initOpId,
      p_entries: [{ player_id: aster, status: "confirmed" }],
      p_expected_roster_version: 0,
    });
    expect(replay.status).toBe(200);
    expect((replay.body as Record<string, unknown>).already_applied).toBe(true);
    expect((replay.body as Record<string, unknown>).charges_created).toBe(0);
  });

  it("A06/A08/A10/A11 + gapped waitlist: concurrent promotion/withdrawal serialize and late reserve appends after R5", async () => {
    const monday = await pickUnusedPastDate(pg, 1, 4);
    const sessionRes = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
      p_session_date: monday,
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = String((sessionRes.body as Record<string, unknown>).id);

    const initRes = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: crypto.randomUUID(),
      p_entries: [
        { player_id: playerIds[0], status: "confirmed" },
        { player_id: playerIds[1], status: "waitlisted", waitlist_position: 2 },
        { player_id: playerIds[2], status: "waitlisted", waitlist_position: 5 },
      ],
      p_expected_roster_version: 0,
    });
    expect(initRes.status).toBe(200);

    // Late waitlisted addition with null position must append at R6 (preserving R2, R5, R6).
    const lateReserve = await rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_player_id: playerIds[3],
      p_status: "waitlisted",
      p_reason: "Late reserve signed up after R5",
      p_operation_id: crypto.randomUUID(),
      p_waitlist_position: null,
    });
    expect(lateReserve.status).toBe(200);
    expect((lateReserve.body as Record<string, unknown>).waitlist_position).toBe(6);

    // Concurrent promotion of playerIds[1] (A08 + concurrency).
    const [promoA, promoB] = await Promise.all([
      rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_player_id: playerIds[1],
        p_status: "confirmed",
        p_reason: "Player agreed to take open spot",
        p_operation_id: crypto.randomUUID(),
      }),
      rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_player_id: playerIds[1],
        p_status: "confirmed",
        p_reason: "Player agreed to take open spot",
        p_operation_id: crypto.randomUUID(),
      }),
    ]);
    expect(promoA.status).toBe(200);
    expect(promoB.status).toBe(200);
    expect(
      [
        Number((promoA.body as Record<string, unknown>).charge_effect_cents),
        Number((promoB.body as Record<string, unknown>).charge_effect_cents),
      ].sort((a, b) => a - b),
    ).toEqual([0, 300]);

    // Concurrent withdrawal of playerIds[0] (A10 + concurrency).
    const [wdA, wdB] = await Promise.all([
      rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_player_id: playerIds[0],
        p_status: "withdrawn",
        p_reason: "Injured during warmup",
        p_operation_id: crypto.randomUUID(),
      }),
      rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
        p_session_id: sessionId,
        p_player_id: playerIds[0],
        p_status: "withdrawn",
        p_reason: "Injured during warmup",
        p_operation_id: crypto.randomUUID(),
      }),
    ]);
    expect(wdA.status).toBe(200);
    expect(wdB.status).toBe(200);
    expect(
      [
        Number((wdA.body as Record<string, unknown>).charge_effect_cents),
        Number((wdB.body as Record<string, unknown>).charge_effect_cents),
      ].sort((a, b) => a - b),
    ).toEqual([-300, 0]);

    // Reconfirm playerIds[0] (A11).
    const reconfirm = await rpcCall(env.apiUrl, "correct_registration", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_player_id: playerIds[0],
      p_status: "confirmed",
      p_reason: "Recovered and played",
      p_operation_id: crypto.randomUUID(),
    });
    expect(reconfirm.status).toBe(200);
    expect((reconfirm.body as Record<string, unknown>).charge_effect_cents).toBe(300);

    const { rows: p0Ledger } = await pg.query<{ entry_type: string; amount_cents: number }>(
      "select entry_type, amount_cents from tfh_admin.ledger_entries where session_id = $1 and player_id = $2 order by created_at asc, id asc",
      [sessionId, playerIds[0]],
    );
    expect(p0Ledger).toEqual([
      { entry_type: "charge", amount_cents: -300 },
      { entry_type: "charge_reversal", amount_cents: 300 },
      { entry_type: "charge", amount_cents: -300 },
    ]);
  });

  it("Blocker 3 round-2 (RPC): mixed reimport adding R2 and R5 while moving smallest-UUID omitted player to waitlist produces R2, R5, R6 + 1 reversal", async () => {
    const monday = await pickUnusedPastDate(pg, 1, 5);
    const sessionRes = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
      p_session_date: monday,
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = String((sessionRes.body as Record<string, unknown>).id);

    // Guarantee omitted UUID sorts strictly before both explicitly ranked reserves.
    const sortedByUuid = [...playerIds].sort();
    const [omitted, kept, reserve2, reserve5] = sortedByUuid;
    expect(omitted < reserve2 && reserve2 < reserve5).toBe(true);

    const initRes = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: crypto.randomUUID(),
      p_entries: [
        { player_id: omitted, status: "confirmed" },
        { player_id: kept, status: "confirmed" },
      ],
      p_expected_roster_version: 0,
    });
    expect(initRes.status).toBe(200);
    expect((initRes.body as Record<string, unknown>).roster_version).toBe(1);

    const reimportOpId = crypto.randomUUID();
    const reimportRes = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: reimportOpId,
      p_entries: [
        { player_id: kept, status: "confirmed" },
        { player_id: reserve2, status: "waitlisted", waitlist_position: 2 },
        { player_id: reserve5, status: "waitlisted", waitlist_position: 5 },
        { player_id: omitted, status: "waitlisted", waitlist_position: null },
      ],
      p_expected_roster_version: 1,
      p_reason: "Moved omitted player to waitlist behind pasted reserves",
    });
    expect(reimportRes.status).toBe(200);
    expect((reimportRes.body as Record<string, unknown>).charges_reversed).toBe(1);
    expect((reimportRes.body as Record<string, unknown>).net_charges_cents).toBe(300);

    const { rows: waitRows } = await pg.query<{ player_id: string; waitlist_position: number }>(
      "select player_id, waitlist_position from tfh_admin.registrations where session_id = $1 and status = 'waitlisted' order by waitlist_position asc",
      [sessionId],
    );
    expect(waitRows).toEqual([
      { player_id: reserve2, waitlist_position: 2 },
      { player_id: reserve5, waitlist_position: 5 },
      { player_id: omitted, waitlist_position: 6 },
    ]);

    // Replay of the same reimport operation_id stays a no-op.
    const replayRes = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: sessionId,
      p_operation_id: reimportOpId,
      p_entries: [
        { player_id: kept, status: "confirmed" },
        { player_id: reserve2, status: "waitlisted", waitlist_position: 2 },
        { player_id: reserve5, status: "waitlisted", waitlist_position: 5 },
        { player_id: omitted, status: "waitlisted", waitlist_position: null },
      ],
      p_expected_roster_version: 1,
      p_reason: "Moved omitted player to waitlist behind pasted reserves",
    });
    expect(replayRes.status).toBe(200);
    expect((replayRes.body as Record<string, unknown>).already_applied).toBe(true);
    expect((replayRes.body as Record<string, unknown>).charges_reversed).toBe(0);
  });

  it("ADR-006 future-date guard (RPC): rejects future session confirmation while allowing today's Amsterdam date", async () => {
    const todayIso = await getAmsterdamToday(pg);
    const future = new Date(`${todayIso}T00:00:00Z`);
    future.setUTCDate(future.getUTCDate() + 45);
    const futureIso = future.toISOString().slice(0, 10);

    // Ensure future session exists (reuse if already created by another run).
    let futureSessionId = "";
    const existingFuture = await pg.query<{ id: string }>(
      "select id from tfh_admin.sessions where session_date = $1",
      [futureIso],
    );
    if (existingFuture.rows[0]) {
      futureSessionId = existingFuture.rows[0].id;
    } else {
      const created = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
        p_session_date: futureIso,
      });
      expect(created.status).toBe(200);
      futureSessionId = String((created.body as Record<string, unknown>).id);
    }

    const futureConfirm = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: futureSessionId,
      p_operation_id: crypto.randomUUID(),
      p_entries: [{ player_id: playerIds[0], status: "confirmed" }],
      p_expected_roster_version: 0,
    });
    expect(futureConfirm.status).toBeGreaterThanOrEqual(400);
    expect((futureConfirm.body as Record<string, unknown>).code).toBe("22023");

    const { rows: futureCheck } = await pg.query<{ status: string; ledger_count: number }>(
      `select s.status, (select count(*)::int from tfh_admin.ledger_entries l where l.session_id = s.id) as ledger_count
       from tfh_admin.sessions s where s.id = $1`,
      [futureSessionId],
    );
    expect(futureCheck[0]).toEqual({ status: "draft", ledger_count: 0 });

    // Confirming on today's Amsterdam session date succeeds.
    let todaySessionId = "";
    let todayVersion = 0;
    const existingToday = await pg.query<{ id: string; roster_version: number }>(
      "select id, roster_version from tfh_admin.sessions where session_date = $1",
      [todayIso],
    );
    if (existingToday.rows[0]) {
      todaySessionId = existingToday.rows[0].id;
      todayVersion = existingToday.rows[0].roster_version;
    } else {
      const createdToday = await rpcCall(env.apiUrl, "create_session", env.anonKey, adminToken, {
        p_session_date: todayIso,
      });
      expect(createdToday.status).toBe(200);
      todaySessionId = String((createdToday.body as Record<string, unknown>).id);
      todayVersion = 0;
    }

    const todayConfirm = await rpcCall(env.apiUrl, "confirm_roster", env.anonKey, adminToken, {
      p_session_id: todaySessionId,
      p_operation_id: crypto.randomUUID(),
      p_entries: [{ player_id: playerIds[0], status: "confirmed" }],
      p_expected_roster_version: todayVersion,
      p_reason: todayVersion > 0 ? "Same-day confirmation check" : null,
    });
    expect(todayConfirm.status).toBe(200);
    expect((todayConfirm.body as Record<string, unknown>).session_status).toBe("confirmed");
  });

  it("A04, A18 & Overview >1,000 rows: list_sessions_summary aggregates all 1,040+ registrations and 1,041+ ledger rows accurately", async () => {
    // Seed 52 consecutive past Fridays (52 * 20 = 1,040 registrations + 1,040 charges + 1 reversal = 1,041 ledger entries).
    const seededSessionIds: string[] = [];
    const startFriday = await pickUnusedPastDate(pg, 5, 6);
    const cursor = new Date(`${startFriday}T00:00:00Z`);

    await pg.query(
      `select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, false)`,
      [adminUserId],
    );
    await pg.query("set role authenticated");

    const entriesJson = JSON.stringify(
      playerIds.map((id) => ({ player_id: id, status: "confirmed" })),
    );
    for (let i = 0; i < 52; i += 1) {
      const iso = cursor.toISOString().slice(0, 10);
      const { rows } = await pg.query<{ id: string }>(
        "select (tfh_admin.create_session($1::date)).id as id",
        [iso],
      );
      const sid = rows[0].id;
      seededSessionIds.push(sid);
      await pg.query("select tfh_admin.confirm_roster($1::uuid, $2::uuid, $3::jsonb, 0)", [
        sid,
        crypto.randomUUID(),
        entriesJson,
      ]);
      cursor.setUTCDate(cursor.getUTCDate() - 7);
    }

    // Withdraw 1 player on the 52nd (oldest) seeded Friday to include a charge reversal across the 1,000-row boundary.
    const oldestSeededId = seededSessionIds[seededSessionIds.length - 1];
    await pg.query(
      "select tfh_admin.correct_registration($1::uuid, $2::uuid, 'withdrawn', 'Reversal past 1000-row cap', $3::uuid)",
      [oldestSeededId, playerIds[0], crypto.randomUUID()],
    );
    await pg.query("reset role");

    // Verify default fee change (A18) does not affect historical charges.
    const settingsRes = await rpcCall(env.apiUrl, "update_settings", env.anonKey, adminToken, {
      p_default_fee_cents: 400,
      p_monday_capacity: 18,
      p_friday_capacity: 30,
      p_friday_capacity_provisional: true,
      p_timezone: "Europe/Amsterdam",
      p_payment_url: null,
    });
    expect(settingsRes.status).toBe(200);

    // Call list_sessions_summary(100) via PostgREST and verify every one of the 52 sessions agrees exactly with the DB.
    const summaryRes = await rpcCall(env.apiUrl, "list_sessions_summary", env.anonKey, adminToken, {
      p_limit: 100,
    });
    expect(summaryRes.status).toBe(200);
    const summaryRows = summaryRes.body as {
      id: string;
      confirmed_count: number;
      net_charges_cents: number;
    }[];
    const summaryById = new Map(summaryRows.map((r) => [r.id, r]));

    let totalSeededNetCents = 0;
    for (const sid of seededSessionIds) {
      const row = summaryById.get(sid);
      expect(row, `summary row present for ${sid}`).toBeDefined();
      if (sid === oldestSeededId) {
        expect(row?.confirmed_count).toBe(19);
        expect(row?.net_charges_cents).toBe(5700);
      } else {
        expect(row?.confirmed_count).toBe(20);
        expect(row?.net_charges_cents).toBe(6000);
      }
      totalSeededNetCents += row?.net_charges_cents ?? 0;
    }
    expect(totalSeededNetCents).toBe(51 * 6000 + 5700);
  });
});
