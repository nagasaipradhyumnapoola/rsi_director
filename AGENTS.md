# Working on Director

Director is a standalone harness for running coding agents on missions, with budgets,
verification, project memory and a self-improvement (RSI) loop. This repository is its own
codebase, written from scratch.

## Ground rules

- **Standalone.** Do not copy code from other harnesses or editors, do not depend on their
  packages, and do not reference them in code, comments, commits or docs. Ideas are fine; code is
  written here.
- **Own architecture.** One background service per profile (`directord`) owns the database. The
  `director` CLI and the desktop app are clients of it.
- **Person-only actions** (approvals, evaluator changes, the reasoner's key, policy promotion and
  rollback) are accepted only from a person: the desktop, or the terminal once a person allows it
  in the desktop for the current run.
- **Credentials** live in the OS credential store. Nothing reads a key back over RPC.
- **No external writes** (push, PR, writing the user's primary checkout) without an explicit,
  bound approval.

## Layout

```
packages/   libraries (proc, profile, core, git, providers, verify, memory, rsi, protocol)
apps/       cli, directord, desktop
docs/       design, plan, guides
```

## Before committing

```
pnpm check
```

runs typecheck, lint, format check, tests and build. All must pass. Never skip hooks.

## Style

- TypeScript, ESM, strict. Relative imports end in `.js`.
- No semicolons, single quotes, 100 columns (Prettier enforces it).
- Files stay under 300 lines; split by responsibility.
- Comments say why, not what. Errors tell the user what to do next.
- Every behavior that guards safety (dispatch, approvals, budgets, verification, credentials) has
  a test.
