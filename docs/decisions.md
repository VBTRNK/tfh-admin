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
