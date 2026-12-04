# TFH Admin

A private attendance and payments admin for a weekly football group. A tool
in the [VibeTrunk](https://vibetrunk.com) hub.

Not live yet.

## What it is now

The sign-in, admin gate and data foundation (S2): email-and-password sign-in
through a server action, server-enforced admin access via `tfh_admin.admins`,
hardened host-only HttpOnly cookies, `private, no-store` headers, a
per-request nonce Content-Security-Policy with `connect-src 'self'`, and plain
screens for sessions, players (with aliases) and settings. Preview deployments
without Supabase variables render "Not configured". Roster import, charges,
payments and CSV exports arrive in later sessions.

## Local development

Needs Node 24, npm, and Docker Desktop (for database, API probe and
authenticated E2E tests).

```powershell
npm ci
npx playwright install chromium   # once per machine
npm run dev                       # http://localhost:3000
npm run verify                    # Docker-free checks (format, lint, types, unit, build, CSP E2E)
```

To run the full local suite against a local Supabase stack (ports `5442x`,
apart from `VBTRNK/kut`'s `5432x`):

```powershell
npx supabase start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor,storage
npm run verify:full               # verify + pgTAP sweep + API security probes + authenticated E2E
```

For local interactive development against the local stack, copy `.env.example`
to `.env.local` and fill in `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from `npx supabase status -o env`. The
app uses no secret key (ADR-003).

## More

- [`AGENTS.md`](AGENTS.md): instructions for agents and contributors.
- [`docs/decisions.md`](docs/decisions.md): the rules and why.
- [`SECURITY.md`](SECURITY.md): reporting a problem.
