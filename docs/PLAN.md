# Plan

Each phase ends green on `pnpm check` and in CI, and is pushed as its own commit.

| Phase | Scope                                                                                                                                                   | State |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| N0    | Workspace, toolchain, CI, `proc` and `profile`, `director doctor`                                                                                       | done  |
| N1    | `core`: database, state machines, events, budgets and usage ledger, bound approvals, dispatch protocol                                                  | done  |
| N2    | `directord` and `protocol`; CLI: project, start, list, status, follow, attach, pause, resume, cancel, approve, decline; scripted provider end to end    | done  |
| N3    | `git` worktrees; Claude Code, Codex and OpenCode providers                                                                                              | done  |
| N4    | `verify`: protected evaluator, `verify`, evidence export with redaction and a checksum manifest                                                         |       |
| N5    | `memory`: project memory and context packs                                                                                                              |       |
| N6    | Desktop: missions, live events, approvals, settings (terminal approvals, reasoner route and key)                                                        |       |
| N7    | `rsi`: reasoner routes, key in the OS credential store, limits, digests and cache, proposals, policy versions, replay, experiment, promote and rollback |       |
| N8    | Fixtures and studies A to D                                                                                                                             |       |
| N9    | Releases: Windows x64 first, then macOS and Linux, with SHA-256 checksums                                                                               |       |
| N10   | Guides and a demo                                                                                                                                       |       |

## Reasoner routes (N7)

Anthropic API, OpenAI API, any OpenAI-compatible endpoint, or the Claude Code, Codex or OpenCode
CLI with its own sign-in. Off by default.
