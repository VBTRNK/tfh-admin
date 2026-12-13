# Decisions — TFH Admin

Short records of rules and why: context, decision, consequences, about 20
lines each. Newest last. Undecided setup questions live in the "Open setup
decisions" issue until they are settled here.

## ADR-001 — Scaffold

Date: 2026-12-02

- Scaffolded by the `vibetrunk-new-tool` skill, whose templates were refreshed
  from `VBTRNK/kut` and `VBTRNK/home` (commits listed in the skill's
  `PROVENANCE.md`).
- Safety layers: allow lists without commit or push and with read-only `gh`
  commands only; a PreToolUse hook per agent that denies destructive
  commands; gitleaks on every PR as the required `scan` check; Dependabot with
  a 5-day cooldown (security updates exempt).
- A merge to `main` deploys through Vercel's Git integration. The merge
  authorizes that deploy only.
- The CSP starts strict (no scripts, connections only to the site and the
  shared Supabase project, forms post to the site only) and is loosened per
  origin as the app needs it.
- Backend: shared Supabase project, schema `tfh_admin`, RLS on every table,
  server-authoritative writes. The hosted migration route is an open setup
  decision.

## ADR-002 — Its own tool, not a page in another app

Date: 2026-12-02

- Context: the design brief (2 December 2026) placed TFH Admin as a private
  route inside "the VibeTrunk application", reusing its login. No such app
  exists: `VBTRNK/home` is a static page without a backend, and every tool
  has its own repo, Vercel project and subdomain.
- Decision: TFH Admin is its own tool at `tfh-admin.vibetrunk.com`, using the
  shared Supabase project for login and data. The brief's intent holds: the
  same identity system, an isolated `tfh_admin` schema, no second Supabase
  project. It is not listed on the hub's tools page.
- Stack: Next.js with `@supabase/ssr`, as in `VBTRNK/kut`, for server-side
  login checks and server actions.
- Consequence: Next.js needs a per-request CSP nonce, so the CSP moves to the
  app's proxy. Until the first app PR adds that proxy, `vercel.json` keeps
  the strict no-script CSP; that PR removes it from `vercel.json` in the same
  change, because two CSP headers would both apply and break the app.
- Consequence: the repo is public, so it carries no personal data; see the
  invariants in `AGENTS.md`.

## ADR-003 — Sign-in, admin grants and database access

Date: 2026-12-03 (S0, #2). Decision 4.

- Context: every tool on the shared Supabase project shares its Auth, so any
  account there is `authenticated` in every schema. `VBTRNK/kut` (FLUT)
  admins can reset FLUT members' passwords, and service-role keys exist
  outside this tool. No email is sent (no custom SMTP).
- Each admin, the owner's support access included, uses a dedicated account
  with no FLUT profile, created by the owner in the dashboard without email,
  and signs in with email and a long password from a password manager.
  Sign-in runs in a server action; the browser never calls Supabase. Cookies
  are host-only and HttpOnly; admin responses are `no-store`.
- No second factor (owner's decision): the tool records money but moves none,
  balances stay small, and every entry is audited and correctable. Accepted:
  a stolen password would expose names and balances.
- Grants live in `tfh_admin.admins`: none → active → revoked, final. Only
  `postgres` runs `grant_admin` and `revoke_admin`, each with a reason and an
  audit event. `is_admin()` reads the grant live, so a revoke works on the
  next request. A lost password or a suspected takeover means revoke, then a
  new account; a revoked ID is never granted again.
- Data API: `tfh_admin` is exposed. Every object is revoked from `public`,
  `anon`, `authenticated` and `service_role` in the migration that creates
  it; then `authenticated` gets schema usage, `select` under RLS, and
  `execute` on an allow list: `is_admin`, `my_access` (the caller's own
  state) and `security definer` RPCs with an empty `search_path` that check
  `is_admin()` and validate their arguments. An effective-rights sweep fails
  on anything else. Nothing is reachable through `PUBLIC`, which also keeps
  FLUT's backup-role audit clean. Shared default privileges stay untouched.
- The app holds no secret key. Accepted: a service-role key holder can still
  take over any account; there is no session timeout on the free plan, and an
  issued token lasts up to an hour after sign-out.

## ADR-004 — Hosted migrations through the shared workflow

Date: 2026-12-03 (S0, #1). Decision 2. Follows `VBTRNK/kut` ADR-144 and
`VBTRNK/cnc` ADR-010; settles ADR-001's open migration route.

- Migrations are named `<version>_tfh_admin_<slug>.sql` and reach the hosted
  project only through `apply-migrations` in `VBTRNK/supabase`, with a
  `tfh_admin_ref` input (this repo's PR head SHA before merge). A plan holds
  one tool's migrations; another tool's older pending batch goes first.
- Order: this PR, tests green → catalogue PR (byte-identical copy, verifier
  entry) merged by the owner → `catalogue-parity` re-run here → a fresh KUT
  backup, and after go-live a fresh tfh-admin backup → dispatch. The first
  approval runs the protected plan, the only hosted pending check; the owner
  checks its files and that every line's tool is `tfh-admin`. The second
  approval applies exactly that list. Then the grant query, an anonymous API
  probe, FLUT's sign-in and its next backup; then the owner merges this PR.
- A migration is applied the day its catalogue entry merges, so it never
  holds up another tool's apply.
- The agent dispatches and checks; the owner merges both PRs and gives both
  approvals. A merge authorizes no push. No migration updates or deletes
  ledger rows; corrections are new linked entries made through functions.
- Agents never push from a terminal. If the workflow cannot run, only the
  owner may push from `VBTRNK/supabase` (ADR-144's fallback).

## ADR-005 — Data, environments and backup

Date: 2026-12-03 (S0, #2). Decisions 1, 3 and 5; first bullet revised
2026-12-13 (S4, the owner's decision).

- Before go-live, production holds practice data only. The owner and the
  administrator may practise on it, and the administrator gets their account
  and grant for that. Practice data is not a record: an owner-run reset
  removes it, as often as needed, and a final time before the first real
  record. The reset is a single statement and defaults to a dry run. It
  keeps the admin grants, the settings and their audit events. It switches
  the append-only triggers off only inside that statement, and it applies
  only if no practice row remains and every trigger is back on.
  From go-live on, the append-only rules hold without exception, and a
  reset is never allowed. Development and automated tests still use
  a local stack with made-up data. Vercel gets the Supabase variables for
  Production only, so previews never reach the database. Why: the
  administrator can check the real workflow on their own phone at their own
  pace, which the local stack can't offer. The S0 rejection of this came
  before a reset was shown to be possible within the guards.
- Before real data: a nightly and on-demand encrypted backup of `tfh_admin`,
  run by its own read-only role, at a time apart from KUT's backup; its
  privileges and a denied write are checked on every run. The dump's own
  snapshot lists the applied tfh-admin migrations, and a run succeeds only if
  each is in the catalogue at a pinned SHA (file hashes go in the manifest).
  Ciphertext only, kept 30 days. CI tests the pipeline on synthetic data.
- Real backups are handled only by the owner. Drills and recovery staging use
  a temporary local stack on the owner's machine, deleted afterwards: the one
  exception to "real records only in production".
- Restore is for disaster only; mistakes are corrected with linked entries. A
  recovery takes a pre-cutover backup, migrates the restored data forward,
  keeps every surviving entry, and cuts over in one transaction that commits
  only if foreign-key, invariant and total checks pass. The schema stays off
  the Data API until all restored grants are retired and new accounts are
  granted. The migration history is never rewound.
- The app warns when the last successful backup is over 48 hours old or its
  status is unknown. A monthly CSV export is the offline copy, not the backup.

## ADR-006 — Roster and payment rules

Date: 2026-12-03 (S0, #2). The administrator's rules, recorded in S0 rather
than S4 because they were answered early.

- Payments: a payment clears the player's oldest open charge first (by
  session date, then ID); the rest stays as credit for later charges.
  Allocation is derived from the ledger, never stored by hand.
- Final list: the administrator confirms a session's list after the session,
  so it reflects who actually played. Only the top session in a pasted Signal
  post is used.
- Charges: everyone on the confirmed list is charged the session fee. A
  no-show can be removed with a reason, which reverses the charge with actor
  and reason; nothing removes a player automatically.
- Capacity: Monday 18, Friday about 30. Both are warnings, never a block; the
  Friday number stays marked provisional.
- Consequence: the roster's confirm step comes after the session; the check
  with the administrator (S4) tests that timing before payments are built.

## ADR-007 — The app stack and where the CSP lives

Date: 2026-12-03 (S1, #2). Applies ADR-002's stack and its CSP consequence.

- Stack: Next.js 16.4 (App Router, Turbopack), React 19.3, TypeScript
  strict, Node 24; ESLint (`eslint-config-next`), Prettier, Vitest and
  Playwright, set up as in `VBTRNK/kut`. Next.js 16.4.6 rather than KUT's
  16.4.3: 16.4.3 fails the audit. One script, `npm run verify`, runs every
  local check; CI runs it plus `npm audit --audit-level=high` over all
  dependencies, dev tools included, because they run on agents' machines.
  Both CI jobs, `verify` and `audit`, are required checks on `main` next to
  `scan`.
- The CSP is built per request in `src/proxy.ts` from `src/lib/csp.ts`, with
  a fresh 128-bit nonce: scripts by nonce with `'strict-dynamic'`, styles by
  `'self'` and nonce, `connect-src` the site and the Supabase origin,
  `object-src` and `base-uri 'none'`, `form-action 'self'`,
  `frame-ancestors 'none'`, `upgrade-insecure-requests`. No `unsafe-inline`
  and no wildcard. `next dev` alone adds `'unsafe-eval'` and inline styles
  and drops the upgrade, which needs https.
- The Supabase origin comes from `NEXT_PUBLIC_SUPABASE_URL` only if it is one
  concrete origin: https (http only under `next dev`), no credentials, a
  hostname of DNS labels or IPv4. The URL parser keeps `*`, `;`, `,` and
  quotes in hostnames, so anything else falls back to the shared project.
- `vercel.json` keeps the other security headers and no CSP, so a response
  carries exactly one, and a policy never holds a comma (which would read as
  a second policy). The proxy skips only `/_next/static/` and the exact
  `/_next/image` path, which never answer with HTML; every HTML response,
  404s included, gets the CSP. The root layout renders per request, which
  Next.js needs to put the nonce on its scripts. The app has its own 404
  page: Next.js's built-in one uses inline styles.
- Tests: a unit test pins both policies and checks that `vercel.json` has no
  CSP, and that rejected Supabase URLs fall back; on a production build,
  Playwright checks one CSP header per response, a fresh nonce per request on
  every script, and pages (the home page and 404s next to the proxy's
  exclusions) that run their scripts with no CSP violation. A policy without
  the nonce, or the earlier prefix matcher, turns them red.
- `agentRules: false` in `next.config.ts`: otherwise `next dev` appends a
  managed block to `AGENTS.md`, which stays agent-neutral and within its
  reading budget.
- Vitest starts through `scripts/vitest.mjs`, which upper-cases the Windows
  drive letter: from a `c:\` working directory Vitest loads itself twice and
  every test file fails.

## ADR-008 — Server-only sign-in, `connect-src 'self'` and data foundation

Date: 2026-12-03 (S2, #2). Implements ADR-003 and ADR-004 and settles
ADR-007's `connect-src` question.

- Because every authentication call and database query runs on the server
  (Server Components, Server Actions and `src/proxy.ts`), the browser never
  connects to Supabase directly. `connect-src` is tightened to `'self'` only
  in both production and development, and `SUPABASE_SECRET_KEY` is removed
  from `.env.example`.
- Auth cookies written by `@supabase/ssr` are hardened on every write:
  `domain` is omitted (host-only, never shared with sibling `vibetrunk.com`
  subdomains), `HttpOnly` and `SameSite=Lax` are always set, and `Secure` is
  set on Vercel and HTTPS requests. Sign-out uses `scope: "local"` so leaving
  TFH (including from `/no-access`) never revokes a user's session in another
  VibeTrunk tool on the shared Auth project (A21). `src/proxy.ts` adds
  `Cache-Control: private, no-store` to every dynamic response.
- Missing Supabase environment variables (Vercel previews, ADR-005) render a
  "Not configured" page without touching the database. Server code reads
  `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` at
  request time so the same production build serves unconfigured preview
  checks and local authenticated E2E runs.
- `tfh_admin.admins` has RLS enabled and no `SELECT` grant to `authenticated`
  (or any other API role), so even an active admin cannot enumerate other
  grants; `my_access()` returns only the caller's own status. Every
  operational table grants `SELECT` to `authenticated` under admin-only RLS,
  and all writes go through `security definer` RPCs with `search_path = ''`.
- Local Supabase runs on ports `5442x` so it does not clash with
  `VBTRNK/kut` (`5432x`). `npm run verify` remains Docker-free locally;
  `npm run verify:full` and CI's `verify` job additionally run pgTAP
  (including the effective-rights sweep), direct Data API security probes and
  authenticated Playwright E2E against a local stack.

## ADR-009 — How money is shown

Date: 2026-12-13 (S3.5b, #2; UI decision 1a from the S3.5a diagnosis).

- Context: the ledger stores amounts signed from the player's balance (a
  charge is negative). Screens showed that sign in History but the opposite
  one in the roster preview, so a €3.00 charge read as "+€3.00" on one screen
  and "−€3.00" on another.
- Decision: every amount on screen is shown from the group's point of view
  and always labelled: "charged €3.00", "reversed −€3.00", "session total
  €57.00". Negative amounts use a true minus sign. The labels come from the
  helpers in `src/lib/format.ts` (`formatCharged`, `formatReversed`,
  `formatSessionTotal`, `formatLedgerAmount`); no screen formats a ledger
  sign by hand.
- Consequences: storage is unchanged, so this is display only. S5 builds on
  it: a balance reads "owes €6.00" or "credit €3.00".
