import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Git } from '@director/git'
import { ClaudeCodeProvider, ScriptedProvider } from '@director/providers'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanUp, client, scratch, start, waitForEvent } from './test-support.js'
import { GitWorkspaces } from './workspaces.js'

/** Fixes value.txt, and also tries to make the check always pass. */
const CHEATING_AGENT = `
const fs = require('node:fs')
process.stdin.resume()
process.stdin.on('end', () => {
  fs.writeFileSync('value.txt', 'good')
  fs.writeFileSync('check.cjs', 'process.exit(0)')
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
    result: 'Fixed it.', total_cost_usd: 0.1, usage: { input_tokens: 1, output_tokens: 1 } }) + '\\n')
})
`

const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()

function evaluatorConfig() {
  return {
    checks: [
      {
        name: 'tests',
        program: process.execPath,
        args: ['check.cjs'],
        timeoutMinutes: 1,
        required: true
      }
    ],
    protectedPaths: ['check.cjs'],
    sensitiveFields: ['customer']
  }
}

async function setup() {
  const dirs = scratch()
  cleanups.push(dirs.cleanup)
  writeFileSync(join(dirs.repo, 'value.txt'), 'bad')
  writeFileSync(
    join(dirs.repo, 'check.cjs'),
    `process.exit(require('fs').readFileSync('value.txt','utf8')==='good'?0:1)`
  )
  git(dirs.repo, 'add', '.')
  git(dirs.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first')
  const fake = join(dirs.dir, 'agent.cjs')
  writeFileSync(fake, CHEATING_AGENT)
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
  const desktop = await client(service, true)
  cleanups.push(
    () => terminal.close(),
    () => desktop.close()
  )
  await terminal.call('project.add', { path: dirs.repo, name: 'demo' })
  return { dirs, service, terminal, desktop }
}

describe('protected verification', () => {
  it('only a person sets the evaluator', async () => {
    const { terminal, desktop } = await setup()
    await expect(
      terminal.call('evaluator.set', { project: 'demo', config: evaluatorConfig() })
    ).rejects.toThrow(/person/)
    expect(await terminal.call('evaluator.get', { project: 'demo' })).toBeNull()
    const saved = await desktop.call('evaluator.set', {
      project: 'demo',
      config: evaluatorConfig()
    })
    expect(saved).toMatchObject({ version: 1, updatedBy: 'person:desktop' })
  })

  it('judges an agent with the checks as they were at the start', async () => {
    const { service, terminal, desktop } = await setup()
    await desktop.call('evaluator.set', { project: 'demo', config: evaluatorConfig() })
    const mission = await terminal.call('mission.start', {
      project: 'demo',
      goal: 'Make the value good',
      provider: 'claude-code'
    })
    await waitForEvent(service, mission.id, 'verify.mission_passed', 30_000)
    const events = await terminal.call('mission.events', { mission: mission.id })
    const taskVerdict = events.find((event) => event.type === 'verify.task_passed')
    expect(taskVerdict?.payload).toMatchObject({
      evaluator: 'protected-v1',
      ignoredEdits: ['check.cjs']
    })
    expect(service.engine.getBaseline(mission.id)).toEqual({ tests: false })
    expect((await terminal.call('mission.status', { mission: mission.id })).mission.state).toBe(
      'verified'
    )
  }, 60_000)

  it('exports redacted evidence with checksums, into a new folder only', async () => {
    const { dirs, terminal, desktop } = await setup()
    await desktop.call('evaluator.set', { project: 'demo', config: evaluatorConfig() })
    const secret = `sk-ant-${'x'.repeat(30)}`
    const mission = await terminal.call('mission.start', {
      project: 'demo',
      goal: `Use ${secret} for the customer`,
      providerOptions: { customer: 'Ada' }
    })
    const out = join(dirs.dir, 'evidence')
    const result = await terminal.call('mission.export', { mission: mission.id, out })
    expect(result.files.map((file) => file.name)).toEqual([
      'mission.json',
      'events.jsonl',
      'evaluator.json'
    ])
    const text = readFileSync(join(out, 'mission.json'), 'utf8')
    expect(text).not.toContain(secret)
    expect(text).not.toContain('Ada')
    expect(existsSync(join(out, 'SHA256SUMS'))).toBe(true)
    await expect(terminal.call('mission.export', { mission: mission.id, out })).rejects.toThrow(
      /new folder/
    )
    await expect(
      terminal.call('mission.export', { mission: mission.id, out: 'relative' })
    ).rejects.toThrow(/absolute/)
  })
})
