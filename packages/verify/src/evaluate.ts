import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CheckResult, EvaluatorConfig, Verdict } from '@director/core'
import { addWorktree, removeWorktree, type Git, type Worktree } from '@director/git'
import { runChecks, type CheckRun } from './checks.js'

export type EvaluationTarget = {
  git: Git
  /** The project's repository; worktrees are made from it. */
  repo: string
  /** A folder of the service's own where the copy is made; replaced if it exists. */
  workdir: string
  config: EvaluatorConfig
  env?: NodeJS.ProcessEnv
}

/** A candidate that routes a protected path through a link, which restoring it would follow. */
export class LinkedPathError extends Error {
  constructor(readonly path: string) {
    super(`protected path ${path} lies under a symbolic link or junction in the candidate`)
    this.name = 'LinkedPathError'
  }
}

/**
 * Refuses a protected path whose parent folders include a link. The candidate's tree is the
 * worker's, so a link there could point anywhere; removing or restoring through it would change
 * files outside the copy.
 */
export async function assertNoLinkedParent(root: string, path: string): Promise<void> {
  let at = root
  for (const part of path.split('/').filter(Boolean).slice(0, -1)) {
    at = join(at, part)
    // oxlint-disable-next-line no-await-in-loop -- each folder is checked before the next
    const stat = await lstat(at).catch(() => null)
    if (!stat) {
      return
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new LinkedPathError(path)
    }
  }
}

/** Literal pathspecs, so a protected path is never read as a glob or magic. */
const literal = (path: string): string => `:(literal)${path}`

/**
 * Puts protected paths back as they were at the start commit and returns what the worker had
 * changed under them. Paths added since are removed; paths that did not exist stay absent.
 */
async function restoreProtected(
  git: Git,
  tree: Worktree,
  startCommit: string,
  paths: readonly string[]
): Promise<string[]> {
  if (paths.length === 0) {
    return []
  }
  const diff = await git.run(tree.path, [
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    startCommit,
    'HEAD',
    '--',
    ...paths.map(literal)
  ])
  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- checked before anything under it is touched
    await assertNoLinkedParent(tree.path, path)
    // oxlint-disable-next-line no-await-in-loop -- each path is removed before it is restored
    await rm(join(tree.path, path), { recursive: true, force: true })
    // oxlint-disable-next-line no-await-in-loop -- one git call at a time in the same worktree
    const existed = await git.run(tree.path, ['cat-file', '-e', `${startCommit}:${path}`], {
      allowFailure: true
    })
    if (existed.code === 0) {
      // oxlint-disable-next-line no-await-in-loop -- one git call at a time in the same worktree
      await git.run(tree.path, ['checkout', startCommit, '--', literal(path)])
    }
  }
  return diff.stdout.split('\0').filter(Boolean)
}

/** Runs the checks on a fresh copy of `commit`. The copy is removed afterwards. */
async function onCopy<T>(
  target: EvaluationTarget,
  commit: string,
  work: (tree: Worktree) => Promise<T>
): Promise<T> {
  const tree = await addWorktree(target.git, {
    repo: target.repo,
    path: target.workdir,
    bases: [commit]
  })
  try {
    return await work(tree)
  } finally {
    await removeWorktree(target.git, target.repo, tree.path).catch(() =>
      rm(tree.path, { recursive: true, force: true })
    )
  }
}

/** Each check's result at the mission's start commit. With no start commit, none passed. */
export async function measureBaseline(
  target: EvaluationTarget,
  startCommit: string | null
): Promise<Record<string, boolean>> {
  if (!startCommit) {
    return Object.fromEntries(target.config.checks.map((check) => [check.name, false]))
  }
  const runs = await onCopy(target, startCommit, (tree) =>
    runChecks(target.config.checks, tree.path, target.env)
  )
  return Object.fromEntries(runs.map((run) => [run.name, run.passed]))
}

/**
 * Whether each failure blocks: a required check always does; any other only if it passed at the
 * start, so a candidate is never blamed for what was already broken. A check the baseline does
 * not know (added since) counts, which errs toward failing.
 */
export function decide(
  runs: readonly CheckRun[],
  baseline: Readonly<Record<string, boolean>>,
  required: ReadonlySet<string>
): CheckResult[] {
  return runs.map((run) => ({
    ...run,
    counted: !run.passed && (required.has(run.name) || baseline[run.name] !== false)
  }))
}

/** Verifies a candidate commit on a copy with protected paths restored. */
export async function evaluateCommit(
  target: EvaluationTarget,
  commit: string,
  startCommit: string | null,
  baseline: Readonly<Record<string, boolean>>,
  evaluator: string
): Promise<Verdict> {
  let outcome
  try {
    outcome = await onCopy(target, commit, async (tree) => {
      const edits = startCommit
        ? await restoreProtected(target.git, tree, startCommit, target.config.protectedPaths)
        : []
      return {
        ignoredEdits: edits,
        runs: await runChecks(target.config.checks, tree.path, target.env)
      }
    })
  } catch (error) {
    if (!(error instanceof LinkedPathError)) {
      throw error
    }
    return {
      passed: false,
      newFailures: [error.message],
      baselineFailures: [],
      checksRun: [],
      evaluator,
      candidateVersion: commit
    }
  }
  const { ignoredEdits, runs } = outcome
  const required = new Set(target.config.checks.filter((c) => c.required).map((c) => c.name))
  const results = decide(runs, baseline, required)
  return {
    passed: results.every((result) => result.passed || !result.counted),
    newFailures: results.filter((r) => r.counted).map((r) => r.name),
    baselineFailures: results.filter((r) => !r.passed && !r.counted).map((r) => r.name),
    checksRun: results.map((result) => result.name),
    evaluator,
    candidateVersion: commit,
    ignoredEdits,
    results
  }
}
