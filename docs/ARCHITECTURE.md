# Architecture

## Processes

- **`directord`**: one background service per profile. It is the only writer of the profile's
  SQLite database, drives missions, talks to providers and runs verification. It listens on a
  named pipe (Windows) or a Unix socket inside the profile folder, readable only by the user.
- **`director`**: the CLI. Every command is a request to `directord`; it starts the service when
  none is running.
- **Desktop**: a Tauri app with a React view of missions. It starts `directord` itself and hands
  it a per-launch secret over the child's stdin, never through a file. Requests on that channel
  come from a person.

## Talking to the service

Clients speak newline-delimited JSON over the service's address: requests with an ID, replies
matched by ID, and pushed events for missions a client follows. A follow replays a mission's
events from a sequence number, then streams new ones, each once and in order, until the mission
settles. Frames are capped at 1 MiB, and a client that stops reading is disconnected.

Every connection starts with a hello carrying the service token. The service writes a fresh token
to `directord.json` in the profile, readable only by the user, each time it starts; the address
itself is a socket inside the profile folder, or a named pipe on Windows. A hello that also
carries the desktop's per-launch secret makes the connection a person channel.

The service drives each mission with one loop at a time: claim a task, send it, record what the
provider reports, verify candidates, repeat. It asks providers about any send whose outcome it does
not know, on start and every few seconds after, but never about a send it is making right then, so
a request is resent only when its provider says it never got it.

## Who may do what

Some actions need a person: approving or declining, changing a project's evaluator, setting the
reasoner's route or key, raising a mission's budget, changing project memory (adding, pinning,
forgetting or compacting entries), and promoting or rolling back a workflow policy. `directord` accepts them
only on the desktop channel, or from the CLI after a person turns on terminal approvals in the
desktop. That switch lives in the service's memory and resets when it restarts, so nothing on disk
can turn it on.

Workers never get a channel to `directord`. They run in their own worktrees with their own CLI
sign-in, and their output comes back as provider events.

## Packages

| Package     | Owns                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `proc`      | Running programs: no shell, PATH lookup that skips the current folder, bounded output, timeouts and aborts that end the whole process tree |
| `profile`   | Where a profile lives                                                                                                                      |
| `core`      | Missions, tasks, attempts, events, budgets and the usage ledger, approvals bound to what they approve, and the dispatch protocol           |
| `git`       | Worktrees and candidate commits, run so a worktree cannot choose a program for git to run                                                  |
| `providers` | Scripted, Claude Code, Codex and OpenCode adapters and their stream parsers                                                                |
| `verify`    | The protected evaluator, baselines, evidence export and redaction                                                                          |
| `memory`    | Project memory and the context packs tasks start with                                                                                      |
| `rsi`       | The reasoner, mission digests, its limits ledger and cache, proposals, policy versions, replay and experiments                             |
| `protocol`  | Request and event schemas shared by the service, CLI and desktop                                                                           |

## Guarantees the design keeps

- **A dispatch is sent at most once.** A send whose reply is lost is reconciled by asking the
  provider before anything is resent.
- **Budgets are reserved before work starts** and settled from what providers report; a turn that
  would pass a limit is never started.
- **Verdicts come from a copy workers cannot reach**, with protected paths restored from the
  mission's start commit, and a check counts against a candidate only if it passed at the start or
  is required.
- **Approvals are bound** to the exact commit, target and action they approve.
- **Exports are redacted**: secrets and configured sensitive fields never leave the profile.
- **The reasoner is frugal**: off by default, runs only when a mission settles, sees a capped
  digest, never sees the same digest twice, and has its own daily and per-run limits.
