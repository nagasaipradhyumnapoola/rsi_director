# Director

Director runs coding agents on missions you can trust. You give it a goal; it splits the work into
tasks, runs each in its own git worktree with Claude Code, Codex or OpenCode, keeps every turn
inside a budget, and accepts a result only when checks you defined pass on a copy no agent can
touch. It remembers what it learned about each project, and a separate reasoner studies finished
missions to improve how Director works, under its own small budget.

> **Status:** early. Phases N0 to N2 are done: the toolchain and process runner, the mission
> engine with budgets, the dispatch protocol and bound approvals, and the `directord` service with
> the `director` CLI, running missions end to end on the scripted provider. Real agents arrive in
> N3. See [docs/PLAN.md](docs/PLAN.md) for what comes next.

## Try it

Needs Node 22.13 or later, pnpm and git 2.31 or later.

```
pnpm install
pnpm build
pnpm director doctor
```

`doctor` checks Node and its built-in SQLite, git, the profile folder, and which agent CLIs are
installed. Agent CLIs use their own sign-in; Director never handles their credentials.

Run a mission on the scripted provider, which plays a run from a script and spends nothing:

```
pnpm director project add path/to/repo --name demo
pnpm director start demo "Add a health check" --follow
pnpm director list
pnpm director status <mission>
```

The first command starts the background service for your profile; `director service stop` ends
it. For several tasks, a budget or a script, pass `--plan plan.json`:

```json
{
  "tasks": [
    { "key": "api", "title": "Add the endpoint", "writeScope": ["src/api"] },
    { "key": "docs", "title": "Document it", "dependsOn": ["api"], "writeScope": ["docs"] }
  ],
  "budget": { "maxUsd": 2, "maxTurns": 10 },
  "providerOptions": { "tasks": { "api": [{ "outcome": "fail" }, { "costUsd": 0.04 }] } }
}
```

Each scripted task lists what its attempts do (`outcome`: `complete`, `fail` or `hang`; `verdict`:
`pass` or `fail`; `costUsd`, `inputTokens`, `outputTokens`); later attempts repeat the last step.

The profile lives in the platform's usual place for per-user app state (`%LOCALAPPDATA%\Director`
on Windows, `~/Library/Application Support/Director` on macOS, `~/.local/state/director` on
Linux). Set `DIRECTOR_HOME` to an absolute path to use another folder.

## How it fits together

```
 director (CLI) ─┐                         ┌─ scripted / Claude Code / Codex / OpenCode
                 ├─ directord (one per ────┤
 desktop app ────┘   profile, owns the DB) └─ protected evaluator, memory, RSI reasoner
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the details.

## Develop

```
pnpm check      # typecheck, lint, format check, tests, build
```

Rules for contributors and coding agents are in [AGENTS.md](AGENTS.md).

## License

MIT. See [LICENSE](LICENSE).
