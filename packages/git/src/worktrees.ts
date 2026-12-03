import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { assertSafeConfig } from './config-guard.js'
import type { Git } from './git.js'

/** The top of the work tree holding `path`, or null when it is not inside one. */
export async function repoRoot(git: Git, path: string): Promise<string | null> {
  const result = await git.run(path, ['rev-parse', '--show-toplevel'], { allowFailure: true })
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : null
}

/** The commit HEAD names, or null for a repository with no commits yet. */
export async function headCommit(git: Git, repo: string): Promise<string | null> {
  const result = await git.run(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
    allowFailure: true
  })
  return result.code === 0 ? result.stdout.trim() : null
}

export class MergeConflictError extends Error {
  constructor(readonly commit: string) {
    super(`The dependencies' candidates conflict: merging ${commit} failed.`)
    this.name = 'MergeConflictError'
  }
}

export type Worktree = { path: string; start: string }

export type WorktreeSpec = {
  repo: string
  path: string
  /** The first is checked out; the rest are merged in, in order. */
  bases: string[]
}

/**
 * Makes a fresh detached worktree at `path`. A worktree already there, left by an earlier send of
 * the same attempt, is replaced: what a run left behind is never trusted as a starting point.
 */
export async function addWorktree(git: Git, spec: WorktreeSpec): Promise<Worktree> {
  const [first, ...rest] = spec.bases
  if (!first) {
    throw new Error('There is no commit to start from: the repository had no commits.')
  }
  await assertSafeConfig(git, spec.repo)
  await removeWorktree(git, spec.repo, spec.path)
  await git.run(spec.repo, ['worktree', 'add', '--detach', '--force', spec.path, first], {
    timeoutMs: 10 * 60_000
  })
  for (const commit of rest) {
    // oxlint-disable-next-line no-await-in-loop -- merges apply one after another, in order
    const merged = await git.run(
      spec.path,
      ['merge', '--no-ff', '--no-edit', '--no-verify', '-m', `Director: merge ${commit}`, commit],
      { allowFailure: true, timeoutMs: 10 * 60_000 }
    )
    if (merged.code !== 0) {
      // oxlint-disable-next-line no-await-in-loop -- the worktree goes before the error is reported
      await removeWorktree(git, spec.repo, spec.path)
      throw new MergeConflictError(commit)
    }
  }
  return { path: spec.path, start: await git.text(spec.path, ['rev-parse', 'HEAD']) }
}

export type Candidate = { commit: string; changedPaths: string[] }

/**
 * Records everything in the worktree as a commit and names it with `ref`. It is built with
 * plumbing, so no hook runs and no branch moves, even if the worker checked one out.
 */
export async function commitCandidate(
  git: Git,
  worktree: Worktree,
  ref: string,
  message: string
): Promise<Candidate> {
  await assertSafeConfig(git, worktree.path)
  await git.run(worktree.path, ['add', '--all'], { timeoutMs: 10 * 60_000 })
  const tree = await git.text(worktree.path, ['write-tree'])
  const head = await git.text(worktree.path, ['rev-parse', 'HEAD'])
  const headTree = await git.text(worktree.path, ['rev-parse', 'HEAD^{tree}'])
  const commit =
    tree === headTree
      ? head
      : await git.text(worktree.path, ['commit-tree', tree, '-p', head, '-F', '-'], {
          input: message
        })
  await git.run(worktree.path, ['update-ref', ref, commit])
  const diff = await git.run(worktree.path, [
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    worktree.start,
    commit
  ])
  return { commit, changedPaths: diff.stdout.split('\0').filter(Boolean) }
}

/** Removes a worktree and git's record of it. Missing worktrees are fine. */
export async function removeWorktree(git: Git, repo: string, path: string): Promise<void> {
  const removed = await git.run(repo, ['worktree', 'remove', '--force', '--force', path], {
    allowFailure: true
  })
  if (removed.code !== 0) {
    await rm(path, { recursive: true, force: true })
    await git.run(repo, ['worktree', 'prune'], { allowFailure: true })
  }
}

/** Where an attempt's worktree lives inside the profile. */
export function worktreePath(
  profileDir: string,
  missionId: string,
  taskKey: string,
  attempt: number
): string {
  return join(profileDir, 'worktrees', safeName(missionId), `${safeName(taskKey)}-${attempt}`)
}

/** The ref naming an attempt's candidate. */
export function candidateRef(missionId: string, taskKey: string, attempt: number): string {
  return `refs/director/${safeName(missionId)}/${safeName(taskKey)}/${attempt}`
}

const safeName = (value: string): string => {
  const name = value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
  if (!/[A-Za-z0-9]/.test(name)) {
    throw new Error(`${JSON.stringify(value)} cannot name a worktree.`)
  }
  return name
}
