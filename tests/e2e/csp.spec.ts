import { expect, test, type APIResponse, type Page } from "@playwright/test";

// Runs against a production build (`next build`, then `next start`) with no
// Supabase environment variables set, matching Vercel preview deployments
// (ADR-005, ADR-007).

const NOT_FOUND_PATHS = [
  "/no-such-page",
  "/favicon.ico",
  "/_next/static-example",
  "/_next/image-example",
  "/_next/image/example",
];

const UNCONFIGURED_PATHS = ["/", "/login", "/no-access", "/players", "/settings"];

function cspHeaders(response: APIResponse): string[] {
  return response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === "content-security-policy")
    .map((header) => header.value);
}

// Exactly one header holding one policy: a comma would join a second policy.
function onlyPolicy(response: APIResponse): string {
  const policies = cspHeaders(response);
  expect(policies, `CSP headers on ${response.url()}`).toHaveLength(1);
  expect(policies[0]).not.toContain(",");
  expect(policies[0]).not.toMatch(/unsafe-/);
  expect(policies[0]).toContain("connect-src 'self'");
  expect(policies[0]).not.toMatch(/https?:\/\//);
  expect(policies[0]).toContain("upgrade-insecure-requests");
  return policies[0];
}

function nonceOf(policy: string): string {
  const match = policy.match(/script-src [^;]*'nonce-([^']+)'/);
  expect(match, `no script nonce in: ${policy}`).not.toBeNull();
  return match![1];
}

// Every script Next.js renders carries this response's nonce.
async function expectNoncedScripts(response: APIResponse, nonce: string) {
  const scripts = (await response.text()).match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`);
}

// Collects CSP violations from the console and from the DOM event.
async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
  const fromConsole: string[] = [];
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) fromConsole.push(message.text());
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
    const fromPage = await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    );
    return [...fromConsole, ...fromPage];
  };
}

// Next.js sets window.next once its client bundle has run, so the nonced
// scripts were allowed.
async function expectScriptsRan(page: Page) {
  await page.waitForFunction(() => Boolean((window as unknown as { next?: unknown }).next), null, {
    timeout: 5_000,
  });
}

test("a response carries exactly one strict CSP, no-store, and a fresh nonce per request", async ({
  request,
}) => {
  const first = await request.get("/");
  const second = await request.get("/");
  expect(first.status()).toBe(200);
  expect(first.headers()["cache-control"]).toContain("private");
  expect(first.headers()["cache-control"]).toContain("no-store");

  const nonce = nonceOf(onlyPolicy(first));
  expect(nonceOf(onlyPolicy(second))).not.toBe(nonce);
  await expectNoncedScripts(first, nonce);
});

for (const route of UNCONFIGURED_PATHS) {
  test(`unconfigured preview route ${route} renders cleanly without a CSP violation`, async ({
    page,
  }) => {
    const violations = await watchViolations(page);

    const navigation = await page.goto(route);
    expect(navigation?.status()).toBe(200);
    expect(navigation?.headers()["cache-control"]).toContain("private");
    expect(navigation?.headers()["cache-control"]).toContain("no-store");
    await expect(page.getByRole("heading", { name: "TFH Admin" })).toBeVisible();
    await expect(page.getByText("Not configured.")).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, nofollow",
    );

    expect(await violations()).toEqual([]);
    await expectScriptsRan(page);
  });
}

for (const path of NOT_FOUND_PATHS) {
  test(`the not-found page at ${path} carries one CSP and runs its scripts`, async ({
    page,
    request,
  }) => {
    const response = await request.get(path);
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).toContain("text/html");
    expect(response.headers()["cache-control"]).toContain("private");
    expect(response.headers()["cache-control"]).toContain("no-store");
    await expectNoncedScripts(response, nonceOf(onlyPolicy(response)));

    const violations = await watchViolations(page);
    const navigation = await page.goto(path);
    expect(navigation?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    expect(
      (await navigation!.headersArray()).filter((h) => /^content-security-policy$/i.test(h.name)),
    ).toHaveLength(1);
    expect(await violations()).toEqual([]);
    await expectScriptsRan(page);
  });
}
