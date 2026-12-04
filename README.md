# Director

Director runs coding agents on missions you can trust. You give it a goal; it splits the work into
tasks, runs each in its own git worktree with Claude Code, Codex or OpenCode, keeps every turn
inside a budget, and accepts a result only when checks you defined pass on a copy no agent can
touch. It remembers what it learned about each project, and a separate reasoner studies finished
missions to improve how Director works, under its own small budget.

> **Status:** early, and complete end to end: the mission engine with budgets and bound
> approvals, the `directord` service and `director` CLI, real agents (Claude Code, Codex,
> OpenCode) in git worktrees, the protected evaluator with redacted evidence export, project
> memory, the desktop app, the self-improvement loop, studies A to D and release builds. See
> [docs/PLAN.md](docs/PLAN.md).

## Install

Download the archive for your platform from a release, check it against `SHA256SUMS`, unpack it,
put its `bin` folder on PATH and run `director doctor`. On Windows the desktop installer is there
too. Both need Node 22.13 or later and git on PATH. [docs/RELEASING.md](docs/RELEASING.md) says how
releases are built and verified.

## Try it

[docs/GUIDE.md](docs/GUIDE.md) walks from a clean machine to a verified mission by a real agent.
`pnpm demo` runs a guided tour in a throwaway profile. Needs Node 22.13 or later, pnpm and git 2.31
or later.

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

### Real agents

Pass `--provider claude-code`, `codex` or `opencode` to `start`. The project must be a git
repository with at least one commit. Each attempt runs in its own detached worktree inside the
profile, starting from the mission's start commit or from its dependencies' candidates merged
together. When the agent finishes, Director records everything it left as a commit named
`refs/director/<mission>/<task>/<attempt>` and removes the worktree; your branches never move.
Changes outside a task's write scope are noted in its handoff.

In the plan's `providerOptions`, `model` picks the agent's model, `timeoutMinutes` (default 60)
ends a run that goes on too long, and for Claude Code `permissionMode` is `acceptEdits` (the
default) or `auto`. Codex runs with `--sandbox workspace-write`. OpenCode allows every tool by
default, so Director starts it denying everything except reading and editing files in its
checkout (no shell, web or outside folders, no `.env` files) and without loading config, plugins
or agents from the checkout. Claude Code in `acceptEdits` mode
cannot run shell commands you have not allowed in its settings; `auto` lets its classifier approve
them.

Director runs git with hooks and fsmonitor switched off and refuses a repository whose own config
names a filter, merge driver or diff program, so nothing in a repository can make Director's git
calls run a program. The agents themselves run as you, with their own sign-in: Director is not a
sandbox.

### Desktop

The desktop app is where a person approves, sets evaluators, reviews memory and turns terminal
approvals on. It needs Rust 1.92 or later besides Node:

```
pnpm build
cd apps/desktop/src-tauri
cargo run
```

It lists missions with their tasks, budget, approvals and live events; projects with their
evaluator and memory, proposals first; and settings with the terminal approval switch and its
current code. Set `DIRECTOR_NODE` to choose the Node it runs.

### Verification and evidence

A real agent's candidate is accepted only by the project's evaluator, which a person sets:

```json
{
  "checks": [
    {
      "name": "tests",
      "program": "pnpm",
      "args": ["test"],
      "timeoutMinutes": 20,
      "required": true
    },
    { "name": "lint", "program": "pnpm", "args": ["lint"] }
  ],
  "protectedPaths": ["tests", "package.json"],
  "sensitiveFields": ["customerId"]
}
```

```
pnpm director evaluator set demo evaluator.json --code
pnpm director evaluator demo
```

Until a project has one, candidates from real agents wait. Each candidate is checked out into a
fresh worktree inside the profile, every protected path is put back as it was at the mission's
start commit (what the agent changed there is listed as ignored), and the checks run there one at a
time with `CI=1`. A failing check counts against the candidate only if it is required or passed at
the start commit, which is measured once per mission. When every task passes, the candidates no
other task built on are merged and checked again as the mission's result.

`director verify <mission>` asks for verification now. `director export <mission> [--out folder]`
writes `mission.json`, `events.jsonl` and `evaluator.json` into a new folder with `manifest.json`
and `SHA256SUMS`. Secret-shaped strings, credential fields and the evaluator's sensitive fields are
redacted first, and an export never writes into a folder that already exists.

### Project memory

Each project keeps short notes, each a `fact`, `convention`, `pitfall` or `outcome`. Every task
starts with a context pack of them, at most 4000 characters: pinned entries first, then the ones
that share the most words with the task or name a path it may change.

```
pnpm director memory add demo convention "Run pnpm check before committing" --code
pnpm director memory demo
```

When a mission settles, Director proposes what it learned: each task's summary and what it left
open, or why the mission failed, with secrets redacted. Proposals come from agents' own words, so
they reach no prompt until a person accepts them (`memory accept <entry>`). Adding, accepting,
pinning, forgetting and compacting entries all need a person.

### Self-improvement

A separate reasoner model reviews settled missions and proposes small changes to the policy
Director runs them under: notes added to every task, lower budget limits, or a different memory
pack size. It is off until a person turns it on, and it has its own route, key and limits.

```
pnpm director reasoner key anthropic --code          # typed at a hidden prompt
pnpm director reasoner set reasoner.json --code      # route, model and limits
pnpm director proposals
pnpm director proposals accept <proposal> --code     # becomes candidate v1; nothing runs it yet
pnpm director policy replay <mission> v1             # dry run: what tasks would start with
pnpm director start demo "Try it" --policy v1 --code # an experiment under the candidate
pnpm director policy stats
pnpm director policy promote v1 --code               # or: policy rollback --code
```

`reasoner.json` looks like:

```json
{
  "enabled": true,
  "route": { "kind": "anthropic", "model": "claude-haiku-5-5" },
  "dailyUsd": 0.5,
  "perRunUsd": 0.05,
  "perRunOutputTokens": 1500,
  "digestChars": 6000
}
```

Routes are `anthropic`, `openai`, `openai-compatible` (any endpoint with a chat completions API,
over https or plain http to this machine), and the `claude-code`, `codex` and `opencode` CLIs,
which use their own sign-in and run in an empty folder: Claude Code and OpenCode with every tool
turned off, Codex in its read-only sandbox, which can still read files on this machine. Prefer an
API route when the digest may hold anything an agent wrote. Check that your plan allows that use
before pointing a subscription CLI at it. API keys go to the operating system's
credential store (Windows Credential Manager, the macOS keychain, or the Secret Service on Linux)
and no request returns them. Add `usdPerMillionInput` and `usdPerMillionOutput` to the route to
price tokens; without prices a run counts its whole reserve.

The reasoner sees a digest of the mission, with secrets redacted: its goal, outcome, tasks, their
summaries, costs and the kinds of event that happened, never file contents. Each run reserves
`perRunUsd` before it calls and stops at `dailyUsd`; the same digest under the same policy is never
sent twice. A proposal that would raise a budget is refused. Accepting one makes a candidate
version; only a person promotes it, starts a mission under it, or rolls back.

The profile lives in the platform's usual place for per-user app state (`%LOCALAPPDATA%\Director`
on Windows, `~/Library/Application Support/Director` on macOS, `~/.local/state/director` on
Linux). Set `DIRECTOR_HOME` to an absolute path to use another folder.

### Studies

`pnpm study all --out ./study-results` runs four studies against the real service on a seeded
fixture: protected verification against a cheating agent, project memory, a policy experiment with
replay, promotion and rollback, and a pause and restart in the middle of a run. Results are
labelled synthetic or live; see [docs/STUDIES.md](docs/STUDIES.md).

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
pnpm smoke      # the built CLI against a real background service
pnpm demo       # the guided tour
```

Rules for contributors and coding agents are in [AGENTS.md](AGENTS.md).

## License

MIT. See [LICENSE](LICENSE).
