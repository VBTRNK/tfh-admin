# TFH Admin

A private attendance and payments admin for a weekly football group. A tool
in the [VibeTrunk](https://vibetrunk.com) hub.

Not live yet.

## What it is now

A scaffold: the agent-safety, security-header and secret-hygiene layer, with
no app code yet. The planned tool lets one administrator create sessions,
paste the Signal roster, record payments made through Tikkie, and see who
owes what. Players need no account, and sign-ups and payments stay where
they are today.

## Local development

No app code yet: the repo holds the safety and security layer only. Run
`node --test tests/agent-hooks.test.cjs` (Node 22+) to test the agent hooks.

## More

- [`AGENTS.md`](AGENTS.md): instructions for agents and contributors.
- [`docs/decisions.md`](docs/decisions.md): the rules and why.
- [`SECURITY.md`](SECURITY.md): reporting a problem.
