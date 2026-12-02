# Security

This repo handles real personal and financial data (player names and
payment records), backed by the shared VibeTrunk Supabase project (schema
`tfh_admin`). Every table has row-level security; the browser never talks to
Postgres directly. Writes go through server actions that call transactional
database functions, which check the caller's admin grant. See
[`AGENTS.md`](AGENTS.md) for the invariants.

The Supabase secret key never gets a public prefix, never ships to the
browser and never appears in a tracked file; only the publishable key does.

If you notice something suspicious (an RLS gap, a CSP bypass, a vulnerable
dependency, a leaked credential), report it privately through GitHub's
[private vulnerability reporting](https://github.com/VBTRNK/tfh-admin/security/advisories/new)
rather than opening a public issue.
