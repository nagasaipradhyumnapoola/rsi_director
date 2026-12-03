import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Git } from '@director/git'
import { ClaudeCodeProvider, ScriptedProvider } from '@director/providers'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanUp, client, scratch, start, waitForEvent } from './test-support.js'
import { GitWorkspaces, outsideScope } from './workspaces.js'

/** Prints what Claude Code would, after leaving a change in its checkout. */
const FAKE_CLAUDE = `
const fs = require('node:fs')
process.stdin.resume()
process.stdin.on('end', () => {
  fs.mkdirSync('api', { recursive: true })
  fs.writeFileSync('api/server.txt', 'serving\\n')
  fs.writeFileSync('stray.txt', 'oops\\n')
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
    result: 'Added the server.', total_cost_usd: 0.5, usage: { input_tokens: 3, output_tokens: 2 } }) + '\\n')
})
`

const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()

describe('real agents', () => {
  it('runs an agent in a worktree and keeps its work as a candidate commit', async () => {
    const dirs = scratch()
    cleanups.push(dirs.cleanup)
    writeFileSync(join(dirs.repo, 'README.md'), 'hello\n')
    git(dirs.repo, 'add', '.')
    git(dirs.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first')
    const startCommit = git(dirs.repo, 'rev-parse', 'HEAD')
    const fake = join(dirs.dir, 'fake-claude.cjs')
    writeFileSync(fake, FAKE_CLAUDE)
    const workspaces = new GitWorkspaces(
      new Git({ noHooksDir: join(dirs.profileDir, 'git', 'no-hooks') }),
      dirs.profileDir
    )
    const service = await start(dirs.profileDir, {
      providers: [
        new ScriptedProvider(),
        new ClaudeCodeProvider({ workspaces, program: process.execPath, prefixArgs: [fake] })
      ]
    })
    cleanups.push(() => service.stop())
    const terminal = await client(service)
    cleanups.push(() => terminal.close())

    await terminal.call('project.add', { path: dirs.repo, name: 'demo' })
    const mission = await terminal.call('mission.start', {
      project: 'demo',
      goal: 'Serve the API',
      provider: 'claude-code',
      tasks: [{ key: 'api', title: 'Build the API', writeScope: ['api'] }]
    })
    expect(mission.startCommit).toBe(startCommit)
    await waitForEvent(service, mission.id, 'provider.completed')

    const detail = await terminal.call('mission.status', { mission: mission.id })
    const task = detail.tasks[0]
    // No verifier judges real agents yet, so the candidate waits.
    expect(task?.state).toBe('candidate')
    const candidate = task?.handoff?.candidateVersion ?? ''
    expect(git(dirs.repo, 'rev-parse', `refs/director/${mission.id}/api/1`)).toBe(candidate)
    expect(task?.handoff?.changedPaths.toSorted()).toEqual(['api/server.txt', 'stray.txt'])
    expect(task?.handoff?.unresolved).toEqual(["changed stray.txt, outside the task's write scope"])
    expect(git(dirs.repo, 'rev-parse', 'HEAD')).toBe(startCommit)
    expect(git(dirs.repo, 'worktree', 'list')).not.toContain('worktrees')
    expect(detail.mission.state).not.toBe('failed')
  })

  it('refuses a folder that is not a git repository', async () => {
    const dirs = scratch()
    cleanups.push(dirs.cleanup)
    const service = await start(dirs.profileDir)
    cleanups.push(() => service.stop())
    const terminal = await client(service)
    cleanups.push(() => terminal.close())
    await expect(terminal.call('project.add', { path: dirs.dir })).rejects.toThrow(
      /not inside a git repository/
    )
  })

  it('tells which changed paths fall outside a write scope', () => {
    expect(outsideScope(['api/a.ts', 'apix/b.ts', 'ui/c.ts'], ['api', 'ui/'])).toEqual([
      'apix/b.ts'
    ])
    expect(outsideScope(['anything'], [])).toEqual([])
  })
})
