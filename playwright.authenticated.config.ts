import { defineConfig, devices } from "@playwright/test";
import { readLocalSupabaseEnv } from "./tests/helpers/local-supabase";

// Runs against a production build (`next build` + `next start`) connected to
// the local Supabase stack (ports 5442x). Refuses any non-loopback URL.
const port = 3201;
const localEnv = readLocalSupabaseEnv();

export default defineConfig({
  testDir: "./tests/e2e-authenticated",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run start -- --hostname 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}/login`,
    reuseExistingServer: false,
    env: {
      ...process.env,
      API_URL: localEnv.apiUrl,
      DB_URL: localEnv.dbUrl,
      ANON_KEY: localEnv.anonKey,
      PUBLISHABLE_KEY: localEnv.publishableKey,
      SERVICE_ROLE_KEY: localEnv.serviceRoleKey,
      NEXT_PUBLIC_SUPABASE_URL: localEnv.apiUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: localEnv.publishableKey,
    },
  },
});
