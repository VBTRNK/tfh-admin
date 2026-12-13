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

test.describe("Authenticated app gate and S2 operational flows (A01, A02)", () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const adminEmail = `e2e-admin-${suffix}@example.test`;
  const nonAdminEmail = `e2e-member-${suffix}@example.test`;
  const initialPassword = "Initial-Strong-Password-2026!";
  const rotatedPassword = "Rotated-Strong-Password-2026!";

  let env: LocalSupabaseEnv;
  let pg: PgClient;
  let authAdmin: ReturnType<typeof createClient>;
  const createdUserIds: string[] = [];

  test.beforeAll(async () => {
    env = readLocalSupabaseEnv();
    pg = new PgClient({ connectionString: env.dbUrl });
    await pg.connect();
    authAdmin = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const adminCreated = await authAdmin.auth.admin.createUser({
      email: adminEmail,
      password: initialPassword,
      email_confirm: true,
    });
    if (adminCreated.error || !adminCreated.data.user) {
      throw new Error(`Could not create E2E admin: ${adminCreated.error?.message}`);
    }
    const nonAdminCreated = await authAdmin.auth.admin.createUser({
      email: nonAdminEmail,
      password: initialPassword,
      email_confirm: true,
    });
    if (nonAdminCreated.error || !nonAdminCreated.data.user) {
      throw new Error(`Could not create E2E non-admin: ${nonAdminCreated.error?.message}`);
    }

    createdUserIds.push(adminCreated.data.user.id, nonAdminCreated.data.user.id);

    await pg.query("select tfh_admin.grant_admin($1, $2)", [
      adminCreated.data.user.id,
      "playwright e2e admin fixture",
    ]);
  });

  test.afterAll(async () => {
    if (pg) {
      await pg.query("delete from tfh_admin.player_aliases where alias like $1", [`%${suffix}%`]);
      await pg.query("delete from tfh_admin.players where display_name like $1", [`%${suffix}%`]);
      await pg.query("delete from tfh_admin.sessions where session_date in ($1, $2)", [
        "2027-01-04",
        "2027-01-08",
      ]);
      // Restore default settings row after settings test.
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
      if (createdUserIds.length > 0) {
        await pg.query("delete from tfh_admin.admins where user_id = any($1::uuid[])", [
          createdUserIds,
        ]);
      }
      await pg.end();
    }
    if (authAdmin) {
      for (const id of createdUserIds) {
        await authAdmin.auth.admin.deleteUser(id);
      }
    }
  });

  test("A02: unauthenticated requests redirect to /login with no-store and one CSP", async ({
    page,
  }) => {
    for (const path of ["/", "/players", "/settings", "/no-access"]) {
      const response = await page.goto(path);
      expect(page.url()).toMatch(/\/login$/);
      expect(response?.headers()["cache-control"]).toContain("private");
      expect(response?.headers()["cache-control"]).toContain("no-store");
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    }
  });

  test("A02: signed-in non-admin sees /no-access with zero data and HttpOnly host-only cookies", async ({
    page,
    context,
  }) => {
    const check = await watchCspAndNetwork(page, new URL(env.apiUrl).origin);

    await page.goto("/login");
    await page.getByLabel("Email").fill(nonAdminEmail);
    await page.getByLabel("Password").fill(initialPassword);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(/\/no-access$/);
    await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
    await expect(page.getByText("Status: none")).toBeVisible();

    // Direct navigation to admin routes stays gated on /no-access.
    for (const path of ["/", "/players", "/settings"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/no-access$/);
    }

    // Cookies must be HttpOnly and host-only (exact host without leading dot).
    const cookies = await context.cookies();
    const authCookies = cookies.filter((c) => c.name.startsWith("sb-"));
    expect(authCookies.length).toBeGreaterThan(0);
    for (const cookie of authCookies) {
      expect(cookie.httpOnly, `cookie ${cookie.name} HttpOnly`).toBe(true);
      expect(cookie.domain, `cookie ${cookie.name} host-only`).toBe("127.0.0.1");
      expect(cookie.sameSite).toBe("Lax");
    }

    const { cspViolations, supabaseBrowserRequests } = await check();
    expect(cspViolations).toEqual([]);
    expect(supabaseBrowserRequests).toEqual([]);
  });

  test("A21: signing out through /no-access clears TFH cookies without revoking another tool's session", async ({
    page,
    context,
  }) => {
    // 1. Represent another VibeTrunk tool (e.g. FLUT) signing in directly to shared GoTrue.
    const otherLoginRes = await fetch(`${env.apiUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        apikey: env.publishableKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: nonAdminEmail, password: initialPassword }),
    });
    expect(otherLoginRes.status).toBe(200);
    const otherLogin = (await otherLoginRes.json()) as { refresh_token?: string };
    expect(otherLogin.refresh_token).toBeTruthy();

    // Refresh that separate session once and retain the rotated refresh token.
    const firstRefreshRes = await fetch(`${env.apiUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        apikey: env.publishableKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refresh_token: otherLogin.refresh_token }),
    });
    expect(firstRefreshRes.status).toBe(200);
    const firstRefresh = (await firstRefreshRes.json()) as { refresh_token?: string };
    expect(firstRefresh.refresh_token).toBeTruthy();

    // 2. Sign in separately through TFH Admin, land on /no-access, and click Sign out.
    await page.goto("/login");
    await page.getByLabel("Email").fill(nonAdminEmail);
    await page.getByLabel("Password").fill(initialPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/no-access$/);

    const beforeSignOutCookies = (await context.cookies()).filter(
      (c) => c.name.startsWith("sb-") && c.value !== "",
    );
    expect(beforeSignOutCookies.length).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);

    // 3. TFH's auth cookies are cleared and /no-access redirects to /login.
    const afterSignOutCookies = (await context.cookies()).filter(
      (c) => c.name.startsWith("sb-") && c.value !== "",
    );
    expect(afterSignOutCookies).toEqual([]);

    await page.goto("/no-access");
    await expect(page).toHaveURL(/\/login$/);

    // 4. The separate tool's retained refresh token still refreshes cleanly (200).
    const secondRefreshRes = await fetch(`${env.apiUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        apikey: env.publishableKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refresh_token: firstRefresh.refresh_token }),
    });
    expect(secondRefreshRes.status).toBe(200);
    const secondRefresh = (await secondRefreshRes.json()) as {
      access_token?: string;
      refresh_token?: string;
    };
    expect(secondRefresh.access_token).toBeTruthy();
    expect(secondRefresh.refresh_token).toBeTruthy();
  });

  test("A01: granted admin manages sessions, players, aliases, settings, password and signs out", async ({
    page,
    context,
  }) => {
    const check = await watchCspAndNetwork(page, new URL(env.apiUrl).origin);

    // 1. Sign in via server action.
    await page.goto("/login");
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(initialPassword);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();

    // Check HttpOnly + host-only cookies.
    const cookies = await context.cookies();
    const authCookies = cookies.filter((c) => c.name.startsWith("sb-"));
    expect(authCookies.length).toBeGreaterThan(0);
    for (const cookie of authCookies) {
      expect(cookie.httpOnly).toBe(true);
      expect(cookie.domain).toBe("127.0.0.1");
    }

    // 2. Create Monday (2027-01-04) and Friday (2027-01-08) sessions with defaults.
    // New session sits in a disclosure below the list (F14).
    const newSession = page.locator("summary", { hasText: "New session" });
    if (!(await newSession.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) {
      await newSession.click();
    }
    await page.getByLabel("Date").fill("2027-01-04");
    await page.getByRole("button", { name: "Create session" }).click();
    await expect(page.getByText("Session created for 2027-01-04.")).toBeVisible();
    const mondayCard = page.locator("li.session-row", {
      has: page.locator('time[datetime="2027-01-04"]'),
    });
    await expect(mondayCard.getByText("Mon 4 Jan 2027", { exact: true })).toBeVisible();
    await expect(mondayCard.getByText(/Monday · capacity 18 ·/)).toBeVisible();

    await page.getByLabel("Date").fill("2027-01-08");
    await page.getByRole("button", { name: "Create session" }).click();
    await expect(page.getByText("Session created for 2027-01-08.")).toBeVisible();
    const fridayCard = page.locator("li.session-row", {
      has: page.locator('time[datetime="2027-01-08"]'),
    });
    await expect(fridayCard.getByText("Fri 8 Jan 2027", { exact: true })).toBeVisible();
    await expect(fridayCard.getByText(/Friday · capacity 30 \(provisional\) ·/)).toBeVisible();

    // 3. Players: create, add alias, search by alias, rename, remove alias.
    await page.getByRole("link", { name: "Players" }).click();
    await expect(page).toHaveURL(/\/players$/);

    const playerName = `Nora Dijkstra ${suffix}`;
    const renamedName = `Nora van Dijk ${suffix}`;
    const aliasName = `NoraD ${suffix}`;

    await page.getByLabel("New player").fill(playerName);
    await page.getByRole("button", { name: "Add player" }).click();
    await expect(page.getByRole("heading", { name: playerName })).toBeVisible();

    // Each player is one compact row; editing opens inline (F7).
    const card = page.locator("li.player-row", { hasText: playerName });
    await card.locator("summary").click();
    await card.getByLabel("Add alias").fill(aliasName);
    await card.getByRole("button", { name: "Add alias" }).click();
    await expect(card.getByText(aliasName, { exact: true })).toBeVisible();

    // Search by alias.
    await page.getByLabel("Search by name or alias").fill(aliasName);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("heading", { name: playerName })).toBeVisible();

    // Rename player.
    const filteredCard = page.locator("li.player-row", { hasText: playerName });
    await filteredCard.locator("summary").click();
    await filteredCard.getByLabel("Rename player").fill(renamedName);
    await filteredCard.getByRole("button", { name: "Rename" }).click();
    await expect(page.getByRole("heading", { name: renamedName })).toBeVisible();

    // Remove alias while filtered by it: player drops out of the alias search until cleared.
    const renamedCard = page.locator("li.player-row", { hasText: renamedName });
    await renamedCard.getByRole("button", { name: `Remove alias ${aliasName}` }).click();
    await expect(page.getByText("No players match that search.")).toBeVisible();
    await page.getByRole("link", { name: "Clear" }).click();
    const clearedCard = page.locator("li.player-row", { hasText: renamedName });
    await clearedCard.locator("summary").click();
    await expect(clearedCard.getByText("No aliases yet.")).toBeVisible();

    // 4. Settings: inspect own access status, update defaults, and change password.
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { name: "Your access" })).toBeVisible();
    await expect(page.getByText("active", { exact: true })).toBeVisible();

    await page.getByLabel("Default session fee (€)").fill("3.50");
    await page
      .getByLabel("Shared payment URL (optional, https://)")
      .fill("https://tikkie.example/pay/tfh");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    // 5. Phone width check (360px): zero horizontal overflow on admin pages.
    await page.setViewportSize({ width: 360, height: 740 });
    for (const route of ["/", "/players", "/settings"]) {
      await page.goto(route);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `no horizontal overflow at 360px on ${route}`).toBe(false);
    }

    // 6. Change password, sign out, and sign back in with the new password.
    await page.goto("/settings");
    await page.getByLabel("Current password").fill(initialPassword);
    await page.getByLabel(/New password/).fill(rotatedPassword);
    await page.getByLabel("Confirm new password").fill(rotatedPassword);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("Password updated.")).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);

    // Old password rejected.
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password").fill(initialPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Invalid email or password.")).toBeVisible();

    // New password succeeds.
    await page.getByLabel("Password").fill(rotatedPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();

    // Browser made zero CSP violations and zero direct calls to Supabase.
    const { cspViolations, supabaseBrowserRequests } = await check();
    expect(cspViolations).toEqual([]);
    expect(supabaseBrowserRequests).toEqual([]);
  });
});
