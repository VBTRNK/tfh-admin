# AGENTS.md

Canonical instructions for every agent (Codex and Claude) in this repo.
`CLAUDE.md` imports this file; edit it here. Open work is GitHub issues.

## Project

TFH Admin is a private attendance and payments admin for a weekly football
group. It is a tool in the [VibeTrunk](https://vibetrunk.com) hub; add no
coupling to `VBTRNK/home` and none to other tools beyond the shared Supabase
project. It is not listed on the hub's tools page.

- Stack: Next.js (App Router) with `@supabase/ssr`, the same setup as
  `VBTRNK/kut`. No app code yet: the first build session adds it.
- Hosting: Vercel project `tfh-admin`, at `https://tfh-admin.vibetrunk.com`
  once live.
- Backend: the shared VibeTrunk Supabase project, schema `tfh_admin` (not
  `public`). Row-level security is on for every table; the browser never
  talks to Postgres directly. Writes go through server actions that call
  transactional, idempotent database functions, which check the caller's
  grant in `tfh_admin.admins` by auth user ID.
- Scope: one functional administrator runs sessions, rosters and payments;
  players have no accounts. Sign-ups stay in Signal and payments in Tikkie.
- A hobby project and a deliberate learning project in production-grade
  practice: clear structure, decisions recorded in `docs/decisions.md`.

## Invariants

These must never be violated; security and data integrity win over
convenience.

- No secret in a tracked file, a log or a browser bundle. `.env.example`
  documents the shape only.
- The Content-Security-Policy stays as strict as the app allows; loosen it
  per origin, never with a wildcard.
- Every table has row-level security. Only the publishable key reaches the
  browser; the secret key is server-only.
- Financial records (charges, payments, reversals) and admin grants change
  only through validated, server-side functions, never direct client
  writes. Financial history is append-only: a correction is a new linked
  entry with actor and reason, never an update or delete.
- Money is integer euro cents. A retried or concurrent request never
  duplicates a financial entry.
- No personal data in this public repo: no player names, real Signal
  rosters, payer details or the administrator's name in tracked files,
  issues, PRs or logs. Development and tests use made-up data only; real
  records exist only in production.

Changing a rule, invariant or public contract means recording it in
`docs/decisions.md`.

## Commands

- No app code yet. `node --test tests/agent-hooks.test.cjs` tests the agent
  hooks.

## Workspace and branches

- `main` is protected: squash merges only, `scan` (gitleaks) must pass.
  Branch (`feat/`, `fix/`, `docs/`, ...) and open a PR; the owner reviews and
  merges. Branches auto-delete on merge. Use conventional commit prefixes.
- Never commit, push, deploy or change hosted state without the owner's
  authorization for that change.

## Release

A merge to `main` deploys to production through Vercel's Git integration. The
merge authorizes that deploy only; other hosted changes need their own yes.
Never run `vercel deploy` or `vercel --prod` by hand unless asked.

## Database

- The route for hosted migrations is not decided yet (see the "Open setup
  decisions" issue). Until it is, a migration reaches the shared project only
  as a local `supabase db push` from `VBTRNK/supabase`, run with the
  owner's explicit OK. Never push from this repo.
- New code degrades gracefully against the old schema until its migration is
  live.

## Agent safety

- Hooks in `.claude/hooks/`, `.codex/hooks/` and `.agents/hooks/` block
  destructive commands (forced deletes, force push, remote branch deletion,
  hard reset, forced clean, broad checkout discards, forced branch deletion,
  downloads piped into an interpreter). What they enforce is non-negotiable;
  changing a guard needs a PR the owner asked for. Codex hooks and rules need
  the repo to be trusted.
- After changing `.codex/rules/project.rules`, run `codex execpolicy check` on
  it: one failing `match` example makes Codex drop the whole file.
- Never auto-allowed: `git commit`, `git push`, state-changing `gh` commands
  (merge, close, comment, rerun, cancel, delete), `supabase functions
  deploy`, real `db push`, `db reset`, `migration repair` and `secrets set`.
- Dependabot waits 5 days after a release; review any manual install in its
  PR diff.

## Documentation map

`README.md` is the current state, `docs/decisions.md` the rules and their
reasons, GitHub issues the open work, and the PR description the narrative.
