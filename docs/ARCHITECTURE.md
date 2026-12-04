# Architecture

## Processes

- **`directord`**: one background service per profile. It is the only writer of the profile's
  SQLite database, drives missions, talks to providers and runs verification. It listens on a
  named pipe (Windows) or a Unix socket inside the profile folder, readable only by the user.
- **`director`**: the CLI. Every command is a request to `directord`; it starts the service when
  none is running.
- **Desktop**: a Tauri shell around a plain TypeScript window, and a Node bridge process. The
  bridge makes a fresh secret each launch, starts `directord` with it on the child's stdin (never
  in a file or argument), and connects with it, so its requests come from a person. The window
  reaches the bridge only through the shell's single `bridge` command and never sees the secret.
  A service the CLI started has no secret: the desktop restarts it with its own when no mission
  has work in flight, and otherwise stays read-only until the person chooses to restart it.

The window shows agents' own words (summaries, progress, memory proposals), so it builds every
element with text nodes, never parsed HTML, and runs under a content security policy that allows
only its own scripts; a test fails the build if the window's code uses an HTML sink. Approvals
come to the window with the hash of the exact subject shown, and a decision carries that hash
back, so it binds to what the person saw.

## Talking to the service

Clients speak newline-delimited JSON over the service's address: requests with an ID, replies
matched by ID, and pushed events for missions a client follows. A follow replays a mission's
events from a sequence number, then streams new ones, each once and in order, until the mission
settles. Frames are capped at 1 MiB, and a client that stops reading is disconnected.

Every connection starts with a hello carrying the service token. The service writes a fresh token
to `directord.json` in the profile, readable only by the user, each time it starts. Elsewhere than
Windows the address is a socket inside the profile folder, which only the user can enter; when the
profile path is too long for a socket it falls back to the user's own runtime folder, never a
shared one such as `/tmp`. On Windows the service holds a lock pipe named after the profile, which
makes it the profile's only service, and serves clients on a second pipe with a fresh random name
written only to `directord.json`, so nobody can create the client pipe first and collect what
clients send. A hello that also carries the desktop's per-launch secret makes the connection a
person channel.

The service drives each mission with one loop at a time: claim a task, send it, record what the
provider reports, verify candidates, repeat. It asks providers about any send whose outcome it does
not know, on start and every few seconds after, but never about a send it is making right then, so
a request is resent only when its provider says it never got it.

## Who may do what

Some actions need a person: approving or declining, changing a project's evaluator, setting the
reasoner's route or key, raising a mission's budget, changing project memory (adding, pinning,
forgetting or compacting entries), and promoting or rolling back a workflow policy. `directord` accepts them
only on the desktop channel, or from the CLI after a person turns on terminal approvals in the
desktop and types the eight-character code the desktop shows when `--code` asks for it. The code is
read from a hidden prompt or piped input, never from the command line, where other processes could
read it, and each code works once: a match replaces it with a new one only the desktop sees. Five wrong codes turn
terminal approvals off again. The switch and its code live in the service's memory and reset when it
restarts, so nothing on disk can turn them on. Starting a mission with a budget above the defaults
counts as raising it.

Director is not a sandbox. Workers run as the same operating-system user as the service, so the
person checks stop a mistaken or misled agent from approving its own work through Director; they
do not stop a process that is already hostile on the machine.

Workers never get a channel to `directord`. They run in their own worktrees with their own CLI
sign-in, and their output comes back as provider events.

Each attempt gets a detached worktree under `<profile>/worktrees/<mission>/<task>-<attempt>`,
checked out at the mission's start commit, or at its dependencies' candidates merged in the order
the task names them; a conflict fails the attempt. When the agent ends, `directord` stages
everything it left, writes the commit with plumbing (no hook runs, no branch moves) under
`refs/director/<mission>/<task>/<attempt>`, puts that commit in the handoff in place of whatever
the agent claimed, and removes the worktree. Every git call runs with hooks pointed at an empty
folder, fsmonitor off, system config skipped and the caller's `GIT_*` variables dropped, and a
repository whose own config names a filter, merge driver or diff program is refused before any
call that could run one.

Verification runs in `directord`, never in a worker. The verifier for a scripted mission plays its
script; for a real agent it is the project's evaluator (stored with a version, who set it and when),
and with none set the candidate waits. A verdict names the evaluator version it came from,
`protected-v<n>`, and carries each check's exit code, duration and a redacted tail of its output.

Project memory is a table in the same database. When the runner claims a task it builds the
task's context pack from the project's active entries; the pack and its ID are part of the
dispatch request, so an attempt records exactly what it was told. Entries a mission proposes stay
`proposed` until a person accepts them, so one agent's output cannot steer the next agent unread.

The self-improvement loop keeps its ledger in the same database: policy versions (one active, the
rest candidates or retired), the reasoner's settings, its runs and their cost, and its proposals.
Missions record the policy version they ran under; a task's pack starts with that version's notes.
When a mission settles, `directord` queues one reasoner review at a time, away from the mission
path. A review builds a redacted digest, books its reserve and checks the daily limit inside one
write, and is refused if the digest's hash was seen before. The reply is parsed as JSON; each
proposal is checked as a patch on the active policy, so one that widens a budget never gets stored.
Nothing a reasoner says changes a policy: accepting makes a candidate, and promoting, rolling back
and starting a mission under anything but the active version are a person's. API keys live only in
the operating system's credential store, written through its own tool with the key on stdin; the
service reads one only to send a request, and no request returns one.

Agent runs live in the service's memory. After a restart a provider says it no longer has a run,
and the request is sent again into a fresh worktree. A service that dies does not end the agent
processes it started; they finish on their own and their output is lost.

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
