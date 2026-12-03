import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UnsafeConfigError } from './config-guard.js'
import { Git } from './git.js'
import {
  addWorktree,
  candidateRef,
  commitCandidate,
  headCommit,
  MergeConflictError,
  removeWorktree,
  repoRoot,
  worktreePath
} from './worktrees.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'director-git-'))
  dirs.push(dir)
  const git = new Git({ noHooksDir: join(dir, 'no-hooks') })
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  await git.run(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  await git.run(repo, ['add', '.'])
  await git.run(repo, ['commit', '-q', '-m', 'first'])
  const start = (await headCommit(git, repo)) as string
  const at = (key: string, attempt = 1) => worktreePath(join(dir, 'profile'), 'msn_1', key, attempt)
  return { dir, git, repo, start, at }
}

describe('git', () => {
  it('knows a repository and its head', async () => {
    const { dir, git, repo, start } = await setup()
    expect(start).toMatch(/^[0-9a-f]{40}$/)
    expect(await repoRoot(git, repo)).toBeTruthy()
    const empty = join(dir, 'empty')
    mkdirSync(empty)
    expect(await repoRoot(git, empty)).toBeNull()
    await git.run(empty, ['init', '-q'])
    expect(await headCommit(git, empty)).toBeNull()
  })

  it('turns a worker run into a candidate commit without moving branches', async () => {
    const { git, repo, start, at } = await setup()
    const tree = await addWorktree(git, { repo, path: at('api'), bases: [start] })
    writeFileSync(join(tree.path, 'a.txt'), 'two\n')
    writeFileSync(join(tree.path, 'b.txt'), 'new\n')
    const ref = candidateRef('msn_1', 'api', 1)
    const candidate = await commitCandidate(git, tree, ref, 'Director: api attempt 1')
    expect(candidate.changedPaths.toSorted()).toEqual(['a.txt', 'b.txt'])
    expect(await git.text(repo, ['rev-parse', ref])).toBe(candidate.commit)
    expect(await git.text(repo, ['rev-parse', 'main'])).toBe(start)
    expect(await git.text(repo, ['log', '-1', '--format=%an %s', candidate.commit])).toBe(
      'Director Director: api attempt 1'
    )
    await removeWorktree(git, repo, tree.path)
    expect(await git.text(repo, ['worktree', 'list', '--porcelain'])).not.toContain(tree.path)
  })

  it('names the unchanged start when a worker changed nothing', async () => {
    const { git, repo, start, at } = await setup()
    const tree = await addWorktree(git, { repo, path: at('noop'), bases: [start] })
    const candidate = await commitCandidate(git, tree, candidateRef('msn_1', 'noop', 1), 'none')
    expect(candidate).toEqual({ commit: start, changedPaths: [] })
  })

  it('merges dependency candidates and reports a conflict', async () => {
    const { git, repo, start, at } = await setup()
    const make = async (key: string, file: string, text: string) => {
      const tree = await addWorktree(git, { repo, path: at(key), bases: [start] })
      writeFileSync(join(tree.path, file), text)
      const { commit } = await commitCandidate(git, tree, candidateRef('msn_1', key, 1), key)
      await removeWorktree(git, repo, tree.path)
      return commit
    }
    const api = await make('api', 'api.txt', 'api\n')
    const ui = await make('ui', 'ui.txt', 'ui\n')
    const both = await addWorktree(git, { repo, path: at('both'), bases: [api, ui] })
    expect(readFileSync(join(both.path, 'ui.txt'), 'utf8')).toBe('ui\n')
    expect(readFileSync(join(both.path, 'api.txt'), 'utf8')).toBe('api\n')

    const left = await make('left', 'a.txt', 'left\n')
    const right = await make('right', 'a.txt', 'right\n')
    await expect(
      addWorktree(git, { repo, path: at('clash'), bases: [left, right] })
    ).rejects.toThrow(MergeConflictError)
  })

  it('never runs hooks, and refuses config that names a program', async () => {
    const { dir, git, repo, start, at } = await setup()
    const marker = join(dir, 'hook-ran')
    const hooks = join(dir, 'hooks')
    mkdirSync(hooks)
    writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755
    })
    await git.run(repo, ['config', 'core.hooksPath', hooks])
    const tree = await addWorktree(git, { repo, path: at('hooked'), bases: [start] })
    expect(() => readFileSync(marker)).toThrow()

    await git.run(repo, ['config', 'filter.evil.clean', 'evil-program'])
    await expect(commitCandidate(git, tree, candidateRef('msn_1', 'h', 1), 'x')).rejects.toThrow(
      UnsafeConfigError
    )
  })
})
