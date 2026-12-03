# TFH Admin

A private attendance and payments admin for a weekly football group. A tool
in the [VibeTrunk](https://vibetrunk.com) hub.

Not live yet.

## What it is now

An app shell: one page saying the tool is not set up yet, served with a
per-request nonce Content-Security-Policy, plus the agent-safety,
security-header and secret-hygiene layer. The planned tool lets one
administrator create sessions, paste the Signal roster, record payments made
through Tikkie, and see who owes what. Players need no account, and sign-ups and payments stay where
they are today.

## Local development

Needs Node 24 and npm.

```powershell
npm ci
npx playwright install chromium   # once per machine
npm run dev                       # http://localhost:3000
npm run verify                    # everything CI checks, before a PR
```

The dev server uses a looser CSP than production (`unsafe-eval` and inline
styles, for React's dev tools); `npm run verify` checks the production one.
There is no database code yet, so no `.env.local` is needed.

## More

- [`AGENTS.md`](AGENTS.md): instructions for agents and contributors.
- [`docs/decisions.md`](docs/decisions.md): the rules and why.
- [`SECURITY.md`](SECURITY.md): reporting a problem.
