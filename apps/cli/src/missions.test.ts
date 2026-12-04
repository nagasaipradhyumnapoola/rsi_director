import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type RunningService } from '@director/directord'
import { afterEach, describe, expect, it } from 'vitest'
import { EXIT, runCli, type Io } from './cli.js'

let service: RunningService | null = null
let dir = ''
afterEach(async () => {
  await service?.stop()
  service = null
  rmSync(dir, { recursive: true, force: true })
})

function workspace() {
  dir = mkdtempSync(join(tmpdir(), 'director-cli-'))
  mkdirSync(join(dir, 'repo'))
  execFileSync('git', ['init', '-q', join(dir, 'repo')])
  let spawned = 0
  const io = (out: string[], err: string[]): Io => ({
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    env: { DIRECTOR_HOME: join(dir, 'profile') },
    cwd: dir,
    readCode: async () => 'NOTACODE',
    spawnService: async (profileDir) => {
      spawned += 1
      service = await startService({ profileDir, sweepMs: 50 })
    }
  })
  const run = async (...argv: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, io(out, err))
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  return { run, spawned: () => spawned }
}

describe('director missions', () => {
  it('starts the service once, then runs a planned mission to verified', async () => {
    const { run, spawned } = workspace()
    expect((await run('project', 'add', 'repo', '--name', 'demo')).out).toContain('Project demo')
    writeFileSync(
      join(dir, 'plan.json'),
      JSON.stringify({
        tasks: [
          { key: 'api', title: 'Build the API', writeScope: ['api'] },
          { key: 'ui', title: 'Build the UI', dependsOn: ['api'], writeScope: ['ui'] }
        ],
        providerOptions: { delayMs: 1 }
      })
    )
    const started = await run('start', 'demo', 'Ship', 'it', '--plan', 'plan.json', '--follow')
    expect(started.code).toBe(EXIT.ok)
    expect(started.out).toContain('task api running -> candidate')
    expect(started.out).toContain('-- the mission is verified')
    expect(spawned()).toBe(1)

    const listed = await run('list', '--json')
    const [mission] = JSON.parse(listed.out) as Array<{ id: string; state: string }>
    expect(mission?.state).toBe('verified')
    const status = await run('status', mission?.id.slice(0, 8) ?? '')
    expect(status.out).toMatch(/passed\s+api\s+Build the API/)
    expect(status.out).toContain('2 of 20 turns')
  })

  it('keeps person-only actions from the terminal', async () => {
    const { run } = workspace()
    await run('project', 'add', 'repo', '--name', 'demo')
    // A run that never ends keeps the mission open while the terminal tries its luck.
    writeFileSync(
      join(dir, 'hang.json'),
      JSON.stringify({ providerOptions: { tasks: { main: [{ outcome: 'hang' }] } } })
    )
    const started = JSON.parse(
      (await run('start', 'demo', 'Wait', '--json', '--max-usd', '1', '--plan', 'hang.json')).out
    ) as { id: string }
    const raise = await run('budget', started.id, '--max-usd', '50')
    expect(raise.code).toBe(EXIT.problem)
    expect(raise.err).toMatch(/Only a person can raise a budget/)

    const approval = service?.engine.requestApproval(started.id, 'push', { commit: 'c0ffee1' })
    const approve = await run('approve', approval?.id ?? '')
    expect(approve.code).toBe(EXIT.problem)
    expect(approve.err).toMatch(/Only a person can decide an approval/)
    const guessed = await run('approve', approval?.id ?? '', '--code')
    expect(guessed.err).toMatch(/Only a person can decide an approval/)
    expect((await run('approvals', started.id)).out).toMatch(/pending\s+push commit=c0ffee1/)
    const big = await run('start', 'demo', 'Big', '--max-usd', '500')
    expect(big.err).toMatch(/budget above the defaults/)
  })

  it('reports usage mistakes and a missing service plainly', async () => {
    const { run, spawned } = workspace()
    expect((await run('service', 'status')).err).toMatch(/No Director service is running/)
    expect(spawned()).toBe(0)
    const noGoal = await run('start', 'demo')
    expect(noGoal.code).toBe(EXIT.usage)
    expect(noGoal.err).toMatch(/Give the goal/)
    expect((await run('status', 'msn_nope')).err).toMatch(/No mission msn_nope/)
    expect((await run('service', 'stop')).out).toContain('stopping')
  })

  it('shows the evaluator, refuses to set it without a person, and exports evidence', async () => {
    const { run } = workspace()
    await run('project', 'add', 'repo', '--name', 'demo')
    expect((await run('evaluator', 'demo')).out).toContain('No evaluator')
    writeFileSync(
      join(dir, 'evaluator.json'),
      JSON.stringify({ checks: [{ name: 't', program: 'node', args: [] }] })
    )
    const refused = await run('evaluator', 'set', 'demo', 'evaluator.json', '--code')
    expect(refused.code).toBe(EXIT.problem)
    expect(refused.err).toMatch(/person/)
    const started = await run('start', 'demo', 'Ship', '--json')
    const { id } = JSON.parse(started.out) as { id: string }
    expect((await run('verify', id)).out).toContain('verification is queued')
    const exported = await run('export', id, '--out', 'evidence')
    expect(exported.code).toBe(EXIT.ok)
    expect(exported.out).toContain('mission.json')
    expect(exported.out).toContain(join(dir, 'evidence'))
  })

  it('lists memory and refuses changes without a person', async () => {
    const { run } = workspace()
    await run('project', 'add', 'repo', '--name', 'demo')
    expect((await run('memory', 'demo')).out).toContain('No memory')
    const refused = await run('memory', 'add', 'demo', 'convention', 'Use pnpm', '--code')
    expect(refused.code).toBe(EXIT.problem)
    expect(refused.err).toMatch(/person/)
    expect((await run('memory', 'compact', 'x', 'mem_1')).code).toBe(EXIT.usage)
  })
})
