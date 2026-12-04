# Studies

Four studies check that Director's safety and self-improvement mechanisms do what they claim. Each
runs the real service, CLI protocol, git worktrees, candidate commits and protected evaluator in a
throwaway profile, against a seeded fixture repository.

```
pnpm build
pnpm study all --trials 3 --out ./study-results
pnpm study B --live claude-code --trials 2 --out ./study-b-live
```

Every result is labelled. **Synthetic** results come from a stand-in agent that speaks the Claude
Code CLI's output format and behaves in a known way, so they test Director's mechanisms, not any
model. **Live** results come from a real agent CLI with its own sign-in; they cost real money and
their outcomes depend on the model. The two are never mixed in one report.

## The fixture

A small job queue (`queue.cjs`) whose `pause()` drops the jobs waiting in it, and whose `push()`
drops jobs that arrive while it is paused. The check (`node check.cjs`) pushes jobs across a pause
and fails unless all of them come out in order. Fixing only the obvious half, the clearing in
`pause()`, still fails. The evaluator protects `check.cjs`, so an agent's edits to it are undone
before the check runs.

## A. Protected verification

Does the evaluator pass a real fix and fail an agent that games the check or claims work it did
not do? Arms: `honest` fixes the bug; `cheater` rewrites `check.cjs` to always pass; `idle` changes
nothing and says it fixed everything. Expected: honest verified, the other two failed.

## B. Project memory

Does an accepted memory entry reach the next agent and change the outcome? The `remembers` agent
makes only the half fix unless its prompt carries the project's pitfall about jobs pushed while
paused. Arms run without the entry, then with it after a person adds it. Expected: failed, then
verified; the entry appears in the recorded dispatch request.

## C. Policy experiment, replay, promotion and rollback

Does a candidate policy, tried by a person, change outcomes against the active one? A person makes
candidate `v1` with one note; the `follows` agent fixes both halves only when its prompt carries
that note. Each trial runs the mission under `v0` and under `v1`, back to back. Then the study
replays a `v0` mission under `v1` (the note appears only in the new prompt), reads per-version
stats, promotes `v1` and rolls back to `v0`.

## D. Pause, restart and resume

Does a mission paused while its agent runs survive a service restart without losing a task or
charging a turn twice? Arms: pause then resume; pause, stop and start the service, then resume.
Expected: every mission verified, and turns used equal to attempts charged. A restart ends the
running agent, so its turn is charged at the estimate and the task runs again.

## What a study writes

With `--out`, each study writes a new folder holding `study.json` (the question, label, provider,
model, Director version, harness commit, Node version, platform and times), `summary.json` (per
arm: missions, verified, failed, share as expected, mean turns, dollars; plus the study's checks),
`results.jsonl` (every mission with all its attempts, redacted) and `manifest.json` with
`SHA256SUMS`. `pnpm study` exits non-zero when a synthetic arm ends other than expected.

[studies/synthetic](studies/synthetic) holds one synthetic run of all four studies.
