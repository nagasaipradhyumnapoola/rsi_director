# Director

Director runs coding agents on missions you can trust. You give it a goal; it splits the work into
tasks, runs each in its own git worktree with Claude Code, Codex or OpenCode, keeps every turn
inside a budget, and accepts a result only when checks you defined pass on a copy no agent can
touch. It remembers what it learned about each project, and a separate reasoner studies finished
missions to improve how Director works, under its own small budget.

> **Status:** early. Phases N0 (foundation) and N1 (core engine) are done: the toolchain, the
> process runner, `director doctor`, and the mission engine with budgets, the dispatch protocol and
> bound approvals. See [docs/PLAN.md](docs/PLAN.md) for what comes next.

## Try it

Needs Node 22.13 or later, pnpm and git 2.31 or later.

```
pnpm install
pnpm build
pnpm director doctor
```

`doctor` checks Node and its built-in SQLite, git, the profile folder, and which agent CLIs are
installed. Agent CLIs use their own sign-in; Director never handles their credentials.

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
