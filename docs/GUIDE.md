# Guide

This guide walks through Director from a clean machine to a verified mission by a real agent,
then the self-improvement loop and the studies. The [README](../README.md) is the reference for
every command and file format; this page is the order to try them in.

## 1. Get it

From a release: download the archive for your platform and `SHA256SUMS`, check the sum, unpack,
and put the `bin` folder on PATH. On Windows the desktop installer is in the same release. See
[RELEASING.md](RELEASING.md) for how to check a download.

From source, with Node 22.13 or later, pnpm and git:

```
pnpm install
pnpm build
pnpm director doctor
```

In a source checkout every `director` command below is `pnpm director`.

## 2. Take the tour

```
pnpm demo
```

The demo makes a throwaway profile and git repository, then registers the project, shows that a
script cannot change project memory, runs a two-task mission on the scripted provider (one task
fails once and is retried), prints its status, exports redacted evidence with SHA-256 sums,
shows the reasoner and policy versions, and stops the service. It needs no agent sign-in and
spends nothing. Add `--study` to run study A as well, or `--keep` to look at the files afterwards.

## 3. Run a real mission

Before you start:

- The project is a git repository with at least one commit.
- One agent CLI is installed and signed in: Claude Code, Codex or OpenCode. `director doctor`
  lists which it found. Check that your plan allows automated use of it.
- The desktop app is open, or you are ready to use terminal approvals (below).

**Register the project and set its evaluator.** Candidates from a real agent wait until the
project has an evaluator, which only a person sets. Write `evaluator.json` with the checks that
decide whether work is done and the paths an agent must not change:

```json
{
  "checks": [{ "name": "tests", "program": "npm", "args": ["test"], "required": true }],
  "protectedPaths": ["test", "package.json"]
}
```

```
director project add path/to/repo --name app
director evaluator set app evaluator.json --code
```

`--code` asks for the code the desktop app shows under Settings once terminal approvals are on.
Each code works once. Without terminal approvals, set the evaluator from the desktop app.

**Start the mission** with a budget you are happy to spend:

```
director start app "Add input validation to the signup form" --provider claude-code --max-usd 2 --follow
```

Director plans one task unless you pass `--plan`. Each attempt runs in its own git worktree inside
the profile; your branches never move. `director attach <mission>` follows with keys: `p` pauses,
`r` resumes, `q` leaves. A mission that runs out of budget is blocked until a person raises it;
one that needs an approval waits for it in the desktop app or `director approve <approval> --code`.

**Check the result.** When every task passes the evaluator, the mission is verified. Each attempt's
work is a commit under `refs/director/<mission>/`, which you can inspect and merge yourself:

```
director status <mission>
git -C path/to/repo for-each-ref refs/director/<mission>/
director export <mission> --out evidence
```

**Keep what was learned.** Missions propose memory entries; accept the useful ones so later
agents start with them:

```
director memory app
director memory accept <entry> --code
```

## 4. Turn on self-improvement

The reasoner is a separate model with its own key and limits. It reads a redacted digest of each
settled mission and proposes small policy changes. Store its key, then enable it:

```
director reasoner key anthropic --code
director reasoner set reasoner.json --code
director reasoner review <mission>
director proposals
```

An accepted proposal becomes a candidate policy. Try it with `policy replay`, run a mission under
it with `start --policy <version> --code`, compare with `policy stats`, and promote or roll back.
Every one of those steps is a person's. The README's Self-improvement section lists the routes and
settings.

## 5. Run the studies

```
pnpm study all --out results
pnpm study A --live claude-code --trials 3 --out results-live
```

Without `--live` a synthetic agent with known behaviour stands in, so each arm has an expected
outcome and a run takes a few minutes. With `--live` a real agent runs and its sign-in pays.
[STUDIES.md](STUDIES.md) explains each study and the files a run writes; committed synthetic
results are in `docs/studies/synthetic`.

## 6. Reproduce everything

```
pnpm check                            # typecheck, lint, format, tests, build
pnpm smoke                            # the built CLI against a real background service
pnpm demo --study                     # the tour above, with study A
pnpm study all --out results          # every study, synthetic
node scripts/release.mjs              # the CLI archive and SHA256SUMS in release/<version>
```

The desktop shell, with Rust 1.92 or later:

```
cd apps/desktop/src-tauri
cargo clippy --locked -- -D warnings
cargo test --locked
cargo run
```

CI runs the same checks on Windows, macOS and Linux for every push.

## 7. When something goes wrong

| What you see                                      | What to do                                                                                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| "Only a person can ..."                           | Do it in the desktop app, or turn on terminal approvals there and pass `--code`.                           |
| A task stays a candidate                          | The project has no evaluator. Set one.                                                                     |
| The mission is blocked on budget                  | `director budget <mission> --max-usd <n> --code`, then `director resume <mission>`.                        |
| The service does not answer                       | Read `directord.log` in the profile folder; `director service stop` and run any command to start it again. |
| The desktop app says the bridge stopped           | Node is not on PATH for the app. Set `DIRECTOR_NODE` to the full path of `node`.                           |
| An agent run ends with a sign-in or quota message | Sign the agent CLI in again in a terminal; Director never handles its credentials.                         |
| `doctor` fails on SQLite                          | Node is older than 22.13. Install a newer Node.                                                            |

## 8. Not done yet

These need something only a person or an outside service can provide:

- **Code signing.** Installers are unsigned, so Windows SmartScreen and macOS Gatekeeper warn.
  Signing needs a certificate the publisher holds.
- **Desktop builds for macOS and Linux.** The CLI archives run there; the desktop bundle is built
  for Windows x64 only so far.
- **Publishing a release.** Pushing a version tag builds a draft release; a person publishes it.
- **Live study results.** The committed results are synthetic. Live runs need an agent sign-in
  and spend from it.
