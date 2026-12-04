import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { readLocalSupabaseEnv, type LocalSupabaseEnv } from "../helpers/local-supabase";

async function watchCspAndNetwork(page: Page, supabaseOrigin: string) {
  const cspViolations: string[] = [];
  const supabaseBrowserRequests: string[] = [];

  page.on("console", (msg) => {
    if (/content security policy/i.test(msg.text())) cspViolations.push(msg.text());
  });
  page.on("request", (req) => {
    if (req.url().startsWith(supabaseOrigin)) {
      supabaseBrowserRequests.push(req.url());
    }
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = seen;
    document.addEventListener("securitypolicyviolation", (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });

  return async () => {
    await page.waitForLoadState("networkidle");
    const domViolations = await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    );
    return {
      cspViolations: [...cspViolations, ...domViolations],
      supabaseBrowserRequests,
    };
  };
}

async function pickUnusedPastDate(
  pg: PgClient,
  targetDayOfWeek: number,
  stepWeeks = 1,
): Promise<string> {
  // Use 2026-07-01..2026-11-30 so interactive UI sessions always appear near the top of `/` (limit 100)
  // while staying disjoint from 2026-01..2026-05 (1,000-row test), 2026-12, and 2024-02.
  const { rows } = await pg.query<{ min_date: string | null }>(
    "select to_char(min(session_date), 'YYYY-MM-DD') as min_date from tfh_admin.sessions where session_date >= date '2026-07-01' and session_date < date '2026-12-01'",
  );
  const base = rows[0]?.min_date
    ? new Date(`${rows[0].min_date}T00:00:00Z`)
    : new Date("2026-11-30T00:00:00Z");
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

test.describe("S3 roster workflow, charges, corrections, concurrency and mobile layout (A04, A06-A11, A18, A22)", () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const adminEmail = `e2e-s3-${suffix}@example.test`;
  const password = "Roster-Strong-Password-2026!";

  let env: LocalSupabaseEnv;
  let pg: PgClient;
  let authAdmin: ReturnType<typeof createClient>;
  let adminUserId = "";
  let mondayDate = "";
  let fridayDate = "";
  let futureDate = "";
  const seededPlayerIds: string[] = [];

  test.beforeAll(async () => {
    env = readLocalSupabaseEnv();
    pg = new PgClient({ connectionString: env.dbUrl });
    await pg.connect();

    authAdmin = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const created = await authAdmin.auth.admin.createUser({
      email: adminEmail,
      password,
      email_confirm: true,
    });
    if (created.error || !created.data.user) {
      throw new Error(`Could not create E2E S3 admin: ${created.error?.message}`);
    }
    adminUserId = created.data.user.id;
    await pg.query("select tfh_admin.grant_admin($1, $2)", [
      adminUserId,
      "Playwright S3 roster workflow fixture",
    ]);

    mondayDate = await pickUnusedPastDate(pg, 1, 1);
    fridayDate = await pickUnusedPastDate(pg, 5, 2);

    const todayIso = await getAmsterdamToday(pg);
    const future = new Date(`${todayIso}T00:00:00Z`);
    future.setUTCDate(future.getUTCDate() + 21);
    futureDate = future.toISOString().slice(0, 10);

    // Seed 22 made-up players for the full workflow, gapped waitlist and two-tab tests.
    await pg.query(
      `select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, false)`,
      [adminUserId],
    );
    await pg.query("set role authenticated");
    for (let i = 1; i <= 22; i += 1) {
      const { rows } = await pg.query<{ id: string }>(
        "select (tfh_admin.create_player($1)).id as id",
        [`Cast ${String(i).padStart(2, "0")} ${suffix}`],
      );
      seededPlayerIds.push(rows[0].id);
    }
    await pg.query("reset role");
  });

  test.afterAll(async () => {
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

  test("paste, resolve, confirm, idempotent reimport, removal reversal, reconfirm, promotion, gapped waitlist, two-tab stale preview, future draft guard, fee snapshot and 360px/200% mobile checks", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const check = await watchCspAndNetwork(page, new URL(env.apiUrl).origin);

    // 1. Sign in.
    await page.goto("/login");
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Create past Monday, past Friday, and future sessions.
    await page.getByLabel("Date").fill(mondayDate);
    await page.getByRole("button", { name: "Create session" }).click();
    await expect(page.getByText(`Session created for ${mondayDate}.`)).toBeVisible();

    await page.getByLabel("Date").fill(fridayDate);
    await page.getByRole("button", { name: "Create session" }).click();
    await expect(page.getByText(`Session created for ${fridayDate}.`)).toBeVisible();

    // Create future draft (may already exist if run repeatedly on the same day).
    await page.getByLabel("Date").fill(futureDate);
    await page.getByRole("button", { name: "Create session" }).click();
    const futureCard = page.locator("li.session-item", { hasText: futureDate });
    await expect(futureCard).toBeVisible();

    // 2b. Blocker 4 (UI): Future draft can be previewed for planning, but Confirm stays disabled.
    await futureCard.getByRole("link", { name: "Open roster" }).click();
    await expect(page.getByRole("heading", { name: futureDate })).toBeVisible();
    await expect(page.getByText(new RegExp(`Future session \\(${futureDate}\\)`))).toBeVisible();
    await page.getByLabel("Signal roster text").fill(`01. Cast 01 ${suffix}\n`);
    await page.getByRole("button", { name: "Preview roster" }).click();
    await expect(page.getByRole("button", { name: /Confirm roster/ })).toBeDisabled();
    await page.getByRole("link", { name: "← All sessions" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 3. Open Monday session.
    const mondayCard = page.locator("li.session-item", { hasText: mondayDate });
    await mondayCard.getByRole("link", { name: "Open roster" }).click();
    await expect(page.getByRole("heading", { name: mondayDate })).toBeVisible();

    // 4. Paste Signal roster with:
    // - 17 known players (including (bibs) tag)
    // - 1 unknown player (will create inline) -> 18
    // - 1 alias typo for Cast 18 (will resolve & save alias) -> 19 (> Monday 18 capacity warning!)
    // - 1 duplicate line (Cast 01 twice)
    // - 2 gapped waitlisted reserve players R2 (Cast 19) and R5 (Cast 20) -> zero charge (A07, Blocker 3)
    // - 1 second session block that must be ignored
    const newPlayerName = `Newcomer ${suffix}`;
    const aliasText = `CastEighteenAlias ${suffix}`;
    const rosterText = [
      "⚽ Harbour Football Group",
      "🕖 19:00 ~ 21:00",
      "————————————————",
      `🗓️ Monday ${mondayDate}`,
      "",
      `01. Cast 01 ${suffix} (bibs)`,
      `02. Cast 02 ${suffix}`,
      `03. Cast 03 ${suffix}`,
      `04. Cast 04 ${suffix}`,
      `05. Cast 05 ${suffix}`,
      `06. Cast 06 ${suffix}`,
      `07. Cast 07 ${suffix}`,
      `08. `,
      `09. Cast 08 ${suffix}`,
      `10. Cast 09 ${suffix}`,
      `11. Cast 10 ${suffix}`,
      `12. Cast 11 ${suffix}`,
      `13. Cast 12 ${suffix}`,
      `14. Cast 13 ${suffix}`,
      `15. Cast 14 ${suffix}`,
      `16. Cast 15 ${suffix}`,
      `17. Cast 16 ${suffix}`,
      `18. Cast 17 ${suffix}`,
      `19. ${newPlayerName}`,
      `20. ${aliasText}`,
      `21. Cast 01 ${suffix}`,
      "",
      "————————————————",
      "⚠️ 18 players max on mondays. Join the reserve list below!",
      "R1. ",
      `R2. Cast 19 ${suffix}`,
      "R3. ",
      "R4. ",
      `R5. Cast 20 ${suffix}`,
      "",
      "————————————————",
      `🗓️ Friday ${fridayDate}`,
      `01. Cast 21 ${suffix}`,
    ].join("\n");

    await page.getByLabel("Signal roster text").fill(rosterText);
    await page.getByRole("button", { name: "Preview roster" }).click();

    await expect(page.getByText("Ignored second session")).toBeVisible();
    await expect(page.getByRole("button", { name: /Confirm roster/ })).toBeDisabled();

    // Resolve unknown line 19 by creating player inline.
    const newcomerLine = page.locator("li.roster-line-card", {
      has: page.locator("strong", { hasText: `19. ${newPlayerName}` }),
    });
    await newcomerLine.getByRole("button", { name: "Create player" }).click();
    await expect(newcomerLine.getByText("Unresolved")).toHaveCount(0);

    // Resolve alias line by picking Cast 18 and keeping "Save as alias" checked.
    const aliasLine = page.locator("li.roster-line-card", {
      has: page.locator("strong", { hasText: `20. ${aliasText}` }),
    });
    await aliasLine.getByLabel("Match to existing player").selectOption({
      label: `Cast 18 ${suffix}`,
    });
    await expect(
      aliasLine.getByRole("checkbox", { name: new RegExp(`Save .*${aliasText}.* as alias`) }),
    ).toBeChecked();

    // Resolve duplicate Cast 01 by ignoring slot 21.
    const dupLine = page.locator("li.roster-line-card", {
      has: page.locator("strong", { hasText: `21. Cast 01 ${suffix}` }),
    });
    await dupLine.getByRole("button", { name: "Ignore line" }).click();

    // Capacity warning shown (19 > 18), but Confirm is enabled!
    await expect(page.getByText(/Capacity warning:.*19 confirmed players/)).toBeVisible();
    const confirmBtn = page.getByRole("button", { name: "Confirm roster (€57.00)" });
    await expect(confirmBtn).toBeEnabled();

    // A22 mobile overflow check while preview is open at 360px + 200% font size.
    await page.setViewportSize({ width: 360, height: 740 });
    const overflowPreview100 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflowPreview100, "A22: no horizontal overflow on preview at 360px 100%").toBe(false);

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
    });
    const overflowPreview200 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflowPreview200, "A22: no horizontal overflow on preview at 360px 200% text").toBe(
      false,
    );
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await page.setViewportSize({ width: 1024, height: 900 });

    // Confirm roster!
    await confirmBtn.click();
    await expect(
      page.getByText(
        /Roster confirmed: 19 confirmed, 19 charge\(s\) added, 0 charge\(s\) reversed\./,
      ),
    ).toBeVisible();

    // Verify gapped waitlist R2 and R5 at €0.00 (A07).
    await expect(page.getByText("€57.00").first()).toBeVisible();
    await expect(page.getByText(`R2. Cast 19 ${suffix}`)).toBeVisible();
    await expect(page.getByText(`R5. Cast 20 ${suffix}`)).toBeVisible();

    // 4b. Blocker 3 (UI): Add late waitlisted player Cast 21 -> must append at R6 after R2 and R5.
    await page.getByLabel("Player").selectOption({ label: `Cast 21 ${suffix}` });
    await page.locator("#late-player-status").selectOption("waitlisted");
    await page
      .getByLabel("Reason for late addition (required)")
      .fill("Late reserve added after R5");
    await page.getByRole("button", { name: "Add player to session" }).click();
    await expect(page.getByText(`R6. Cast 21 ${suffix}`)).toBeVisible();

    const waitlistHeadings = await page
      .locator("li.roster-line-card strong")
      .filter({ hasText: /^R\d+\./ })
      .allTextContents();
    expect(waitlistHeadings).toEqual([
      `R2. Cast 19 ${suffix}`,
      `R5. Cast 20 ${suffix}`,
      `R6. Cast 21 ${suffix}`,
    ]);

    // 5. A06: Paste exact same roster -> zero financial effect.
    const cleanSameRoster = [
      `🗓️ Monday ${mondayDate}`,
      `01. Cast 01 ${suffix} (bibs)`,
      `02. Cast 02 ${suffix}`,
      `03. Cast 03 ${suffix}`,
      `04. Cast 04 ${suffix}`,
      `05. Cast 05 ${suffix}`,
      `06. Cast 06 ${suffix}`,
      `07. Cast 07 ${suffix}`,
      `08. Cast 08 ${suffix}`,
      `09. Cast 09 ${suffix}`,
      `10. Cast 10 ${suffix}`,
      `11. Cast 11 ${suffix}`,
      `12. Cast 12 ${suffix}`,
      `13. Cast 13 ${suffix}`,
      `14. Cast 14 ${suffix}`,
      `15. Cast 15 ${suffix}`,
      `16. Cast 16 ${suffix}`,
      `17. Cast 17 ${suffix}`,
      `18. ${newPlayerName}`,
      `19. ${aliasText}`,
      "Waiting list:",
      `R2. Cast 19 ${suffix}`,
      `R5. Cast 20 ${suffix}`,
      `R6. Cast 21 ${suffix}`,
    ].join("\n");

    await page.getByLabel("Signal roster text").fill(cleanSameRoster);
    await page.getByRole("button", { name: "Preview roster" }).click();
    await expect(
      page.getByText("No changes detected — confirming will have zero financial effect."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Apply roster changes" }).click();
    await expect(
      page.getByText("Roster matches the current session — no financial changes made."),
    ).toBeVisible();

    // 6. Blocker 1 (UI two-tab stale preview):
    // Tab A previews removing Cast 02 (explicit Withdraw + reason).
    const missingCast02Roster = cleanSameRoster.replace(`02. Cast 02 ${suffix}\n`, "");
    await page.getByLabel("Signal roster text").fill(missingCast02Roster);
    await page.getByRole("button", { name: "Preview roster" }).click();
    await expect(page.getByText(/Missing from paste \(1\)/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply roster changes" })).toBeDisabled();

    await page.getByLabel(`Action for Cast 02 ${suffix}`).selectOption("withdraw");
    // N1 check: full reversal explanation shown clearly below select.
    await expect(page.getByText("Selected: Withdraw — reverses €3.00 charge.")).toBeVisible();
    await page.getByLabel("Reason for roster change (required)").fill("Left early before kickoff");

    // Open Tab B on the same session and withdraw Cast 01.
    const tabB = await context.newPage();
    await tabB.goto(page.url());
    const tabBCast01 = tabB
      .locator("li.roster-line-card", {
        has: tabB.locator("strong", { hasText: `Cast 01 ${suffix}` }),
      })
      .filter({ has: tabB.getByRole("button", { name: "Withdraw" }) });
    await tabBCast01.getByRole("button", { name: "Withdraw" }).click();
    await tabB.getByLabel("Correction reason (required)").fill("Cast 01 withdrew in second tab");
    await tabB.getByRole("button", { name: "Apply correction" }).click();
    await expect(tabB.getByText("Registration updated.")).toBeVisible();
    await tabB.close();

    // Return to Tab A and click Apply on its stale preview -> MUST fail with conflict, leave Cast 01 withdrawn and Cast 02 confirmed!
    await page.getByRole("button", { name: "Apply roster changes" }).click();
    await expect(
      page.getByText(/This session's roster changed since you opened this preview/),
    ).toBeVisible();

    // Verify Cast 01 stays Withdrawn (has Reconfirm button) and Cast 02 stays Confirmed (has Withdraw button).
    await expect(
      page.locator("li.roster-line-card", {
        hasText: `Cast 01 ${suffix}`,
        has: page.getByRole("button", { name: "Reconfirm" }),
      }),
    ).toBeVisible();
    await expect(
      page.locator("li.roster-line-card", {
        hasText: `Cast 02 ${suffix}`,
        has: page.getByRole("button", { name: "Withdraw" }),
      }),
    ).toBeVisible();

    // 7. A10 + A11: Now reconfirm Cast 01 (earlier reversal stays visible!) and withdraw Cast 02 cleanly.
    const cast01WithdrawnCard = page.locator("li.roster-line-card", {
      hasText: `Cast 01 ${suffix}`,
      has: page.getByRole("button", { name: "Reconfirm" }),
    });
    await cast01WithdrawnCard.getByRole("button", { name: "Reconfirm" }).click();
    await page.getByLabel("Correction reason (required)").fill("Came back and played full match");
    await page.getByRole("button", { name: "Apply correction" }).click();
    await expect(page.getByText("Registration updated.")).toBeVisible();
    await expect(page.getByText("Charge reversal").first()).toBeVisible();
    await expect(page.getByText("€57.00").first()).toBeVisible();

    // 8. A08: Promote waitlisted Cast 19 -> 1 new charge added (€60.00 total).
    const cast19Card = page.locator("li.roster-line-card", {
      hasText: `R2. Cast 19 ${suffix}`,
      has: page.getByRole("button", { name: "Promote to confirmed" }),
    });
    await cast19Card.getByRole("button", { name: "Promote to confirmed" }).click();
    await page.getByLabel("Correction reason (required)").fill("Player agreed to take open spot");
    await page.getByRole("button", { name: "Apply correction" }).click();
    await expect(page.getByText("Registration updated.")).toBeVisible();
    await expect(page.getByText("€60.00").first()).toBeVisible();

    // 9. Overview shows Confirmed count and Net charges (€60.00).
    await page.getByRole("link", { name: "← All sessions" }).click();
    await expect(page).toHaveURL(/\/$/);
    const updatedMondayCard = page.locator("li.session-item", { hasText: mondayDate });
    await expect(updatedMondayCard.getByText("Confirmed: 20")).toBeVisible();
    await expect(updatedMondayCard.getByText("Net charges: €60.00")).toBeVisible();

    // 10. A04: Open Friday session, confirm 20 players at €3 -> €60.00 expected, no Friday cap enforced.
    const fridayCard = page.locator("li.session-item", { hasText: fridayDate });
    await fridayCard.getByRole("link", { name: "Open roster" }).click();
    const fridayRoster = [
      `🗓️ Friday ${fridayDate}`,
      ...Array.from(
        { length: 20 },
        (_, i) =>
          `${String(i + 1).padStart(2, "0")}. Cast ${String(i + 1).padStart(2, "0")} ${suffix}`,
      ),
    ].join("\n");
    await page.getByLabel("Signal roster text").fill(fridayRoster);
    await page.getByRole("button", { name: "Preview roster" }).click();
    await page.getByRole("button", { name: "Confirm roster (€60.00)" }).click();
    await expect(
      page.getByText(
        /Roster confirmed: 20 confirmed, 20 charge\(s\) added, 0 charge\(s\) reversed\./,
      ),
    ).toBeVisible();

    // 11. A18: Change default fee to €4.50 and verify Friday's €60.00 is untouched.
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByLabel("Default session fee (€)").fill("4.50");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.getByRole("link", { name: "Sessions" }).click();
    const checkedFridayCard = page.locator("li.session-item", { hasText: fridayDate });
    await expect(checkedFridayCard.getByText("Net charges: €60.00")).toBeVisible();

    // 12. A22: Phone-width (360px) checks at 100% and 200% text on overview and confirmed session detail.
    await page.setViewportSize({ width: 360, height: 740 });
    for (const fontSize of ["", "32px"]) {
      await page.goto("/");
      await page.evaluate((fs) => {
        document.documentElement.style.fontSize = fs;
      }, fontSize);
      const ovOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(ovOverflow, `A22: overview overflow at 360px font=${fontSize || "default"}`).toBe(
        false,
      );

      await page
        .locator("li.session-item", { hasText: mondayDate })
        .getByRole("link", { name: "Open roster" })
        .click();
      await expect(page.getByRole("heading", { name: mondayDate })).toBeVisible();
      await page.evaluate((fs) => {
        document.documentElement.style.fontSize = fs;
      }, fontSize);
      const detailOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(
        detailOverflow,
        `A22: session detail overflow at 360px font=${fontSize || "default"}`,
      ).toBe(false);
    }

    const { cspViolations, supabaseBrowserRequests } = await check();
    expect(cspViolations).toEqual([]);
    expect(supabaseBrowserRequests).toEqual([]);
  });

  test("Overview totals stay exact beyond 1,000 registrations and ledger entries including a reversal (Blocker 2 UI)", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // Seed 52 recent past sessions (in early 2026, guaranteed in top 100 on overview) with 20 players each
    // = 1,040 registrations + 1,040 charges + 1 reversal on the 52nd session = 1,041 ledger entries.
    const { rows: maxOld } = await pg.query<{ min_date: string | null }>(
      "select to_char(min(session_date), 'YYYY-MM-DD') as min_date from tfh_admin.sessions where session_date < date '2026-06-01' and session_date >= date '2026-01-01'",
    );
    const cursor = maxOld[0]?.min_date
      ? new Date(`${maxOld[0].min_date}T00:00:00Z`)
      : new Date("2026-05-30T00:00:00Z");
    cursor.setUTCDate(cursor.getUTCDate() - 1);

    await pg.query(
      `select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, false)`,
      [adminUserId],
    );
    await pg.query("set role authenticated");

    // Ensure settings default fee is 300 cents before seeding.
    await pg.query("select tfh_admin.update_settings(300, 18, 30, true, 'Europe/Amsterdam', null)");

    const p20Entries = JSON.stringify(
      seededPlayerIds.slice(0, 20).map((id) => ({ player_id: id, status: "confirmed" })),
    );
    let oldestDate = "";
    let oldestSessionId = "";

    for (let i = 0; i < 52; i += 1) {
      const iso = cursor.toISOString().slice(0, 10);
      const { rows } = await pg.query<{ id: string }>(
        "select (tfh_admin.create_session($1::date)).id as id",
        [iso],
      );
      await pg.query("select tfh_admin.confirm_roster($1::uuid, $2::uuid, $3::jsonb, 0)", [
        rows[0].id,
        crypto.randomUUID(),
        p20Entries,
      ]);
      oldestDate = iso;
      oldestSessionId = rows[0].id;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }

    await pg.query(
      "select tfh_admin.correct_registration($1::uuid, $2::uuid, 'withdrawn', 'Overview 1000-row reversal check', $3::uuid)",
      [oldestSessionId, seededPlayerIds[0], crypto.randomUUID()],
    );
    await pg.query("reset role");

    await page.goto("/login");
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);

    // The 52nd seeded session (past the 1,000-row PostgREST cap) must show exact Confirmed: 19 and Net charges: €57.00 on the overview.
    const oldestCard = page.locator("li.session-item", { hasText: oldestDate });
    await expect(oldestCard.getByText("Confirmed: 19")).toBeVisible();
    await expect(oldestCard.getByText("Net charges: €57.00")).toBeVisible();

    // Open its session detail and confirm the overview and detail agree exactly.
    await oldestCard.getByRole("link", { name: "Open roster" }).click();
    await expect(page.getByRole("heading", { name: oldestDate })).toBeVisible();
    await expect(page.getByText("€57.00").first()).toBeVisible();
  });

  test("Mixed reimport moving smallest-UUID omitted player to waitlist behind explicit R2 and R5 yields R2, R5, R6 + 1 reversal (Blocker 3 round-2 UI)", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // Pick 4 seeded players ordered strictly by UUID so the omitted confirmed player sorts first.
    const { rows: orderedPlayers } = await pg.query<{ id: string; display_name: string }>(
      "select id, display_name from tfh_admin.players where id = any($1::uuid[]) order by id asc limit 4",
      [seededPlayerIds],
    );
    const [omitted, kept, reserve2, reserve5] = orderedPlayers;
    expect(omitted.id < reserve2.id && reserve2.id < reserve5.id).toBe(true);

    const mixedDate = await pickUnusedPastDate(pg, 1, 3);

    await page.goto("/login");
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);

    // Ensure default fee is €3.00 via DB before creating session.
    await pg.query("update tfh_admin.settings set default_fee_cents = 300 where id = true");

    await page.getByLabel("Date").fill(mixedDate);
    await page.getByRole("button", { name: "Create session" }).click();
    await expect(page.getByText(`Session created for ${mixedDate}.`)).toBeVisible();

    const mixedCard = page.locator("li.session-item", { hasText: mixedDate });
    await mixedCard.getByRole("link", { name: "Open roster" }).click();
    await expect(page.getByRole("heading", { name: mixedDate })).toBeVisible();

    // 1. Confirm two players (omitted + kept) with an empty waitlist.
    await page
      .getByLabel("Signal roster text")
      .fill(`🗓️ Monday ${mixedDate}\n01. ${omitted.display_name}\n02. ${kept.display_name}\n`);
    await page.getByRole("button", { name: "Preview roster" }).click();
    await page.getByRole("button", { name: "Confirm roster (€6.00)" }).click();
    await expect(
      page.getByText(
        /Roster confirmed: 2 confirmed, 2 charge\(s\) added, 0 charge\(s\) reversed\./,
      ),
    ).toBeVisible();

    // 2. Reimport keeping `kept`, adding explicit R2 and R5, and choosing Move to waitlisted for omitted.
    const reimportText = [
      `🗓️ Monday ${mixedDate}`,
      `01. ${kept.display_name}`,
      "⚠️ 18 players max on mondays. Join the reserve list below!",
      "R1. ",
      `R2. ${reserve2.display_name}`,
      "R3. ",
      "R4. ",
      `R5. ${reserve5.display_name}`,
    ].join("\n");
    await page.getByLabel("Signal roster text").fill(reimportText);
    await page.getByRole("button", { name: "Preview roster" }).click();

    await page.getByLabel(`Action for ${omitted.display_name}`).selectOption("waitlist");
    await expect(
      page.getByText("Selected: Move to waitlisted — reverses €3.00 charge."),
    ).toBeVisible();
    await page
      .getByLabel("Reason for roster change (required)")
      .fill("Moved omitted player to waitlist behind pasted reserves");
    await page.getByRole("button", { name: "Apply roster changes" }).click();

    await expect(
      page.getByText(
        /Roster confirmed: 1 confirmed, 0 charge\(s\) added, 1 charge\(s\) reversed\./,
      ),
    ).toBeVisible();
    await expect(page.getByText("Charge reversal").first()).toBeVisible();

    const waitlistHeadings = await page
      .locator("li.roster-line-card strong")
      .filter({ hasText: /^R\d+\./ })
      .allTextContents();
    expect(waitlistHeadings).toEqual([
      `R2. ${reserve2.display_name}`,
      `R5. ${reserve5.display_name}`,
      `R6. ${omitted.display_name}`,
    ]);
  });
});
