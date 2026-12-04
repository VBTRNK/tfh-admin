import { execFileSync } from "node:child_process";

export type LocalSupabaseEnv = {
  apiUrl: string;
  dbUrl: string;
  anonKey: string;
  publishableKey: string;
  serviceRoleKey: string;
};

function assertLoopback(raw: string, label: string): string {
  const url = new URL(raw);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`Refusing non-loopback ${label}: ${url.hostname}`);
  }
  return raw;
}

function querySupabaseStatusEnv(): Record<string, string> {
  const output =
    process.platform === "win32"
      ? execFileSync("cmd.exe", ["/d", "/s", "/c", "npx supabase status -o env"], {
          encoding: "utf8",
        })
      : execFileSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8" });

  const values: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
    if (match) {
      values[match[1]] = match[2];
    }
  }
  return values;
}

export function readLocalSupabaseEnv(): LocalSupabaseEnv {
  let apiUrl = process.env.API_URL;
  let dbUrl = process.env.DB_URL;
  let anonKey = process.env.ANON_KEY;
  let publishableKey = process.env.PUBLISHABLE_KEY ?? process.env.ANON_KEY;
  let serviceRoleKey = process.env.SERVICE_ROLE_KEY;

  if (!apiUrl || !dbUrl || !anonKey || !publishableKey || !serviceRoleKey) {
    const fromCli = querySupabaseStatusEnv();
    apiUrl ??= fromCli.API_URL;
    dbUrl ??= fromCli.DB_URL;
    anonKey ??= fromCli.ANON_KEY;
    publishableKey ??= fromCli.PUBLISHABLE_KEY ?? fromCli.ANON_KEY;
    serviceRoleKey ??= fromCli.SERVICE_ROLE_KEY;
  }

  if (!apiUrl || !dbUrl || !anonKey || !publishableKey || !serviceRoleKey) {
    throw new Error("Local Supabase stack is not running. Start it with `npx supabase start`.");
  }

  return {
    apiUrl: assertLoopback(apiUrl, "API_URL"),
    dbUrl: assertLoopback(dbUrl, "DB_URL"),
    anonKey,
    publishableKey,
    serviceRoleKey,
  };
}
