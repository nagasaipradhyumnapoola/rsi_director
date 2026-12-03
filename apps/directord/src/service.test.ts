import { afterEach, describe, expect, it } from 'vitest'
import type { RunningService } from './service.js'
import { cleanUp, client, followToEnd, scratch, start, waitForEvent } from './test-support.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

async function setup() {
  const dirs = scratch()
  cleanups.push(dirs.cleanup)
  const service = await start(dirs.profileDir)
  cleanups.push(() => service.stop())
  const cli = await client(service)
  cleanups.push(() => cli.close())
  await cli.call('project.add', { path: dirs.repo, name: 'demo' })
  return { ...dirs, service, cli }
}

const twoTasks = [
  { key: 'a', title: 'First', writeScope: ['src/a'] },
  { key: 'b', title: 'Second', dependsOn: ['a'], writeScope: ['src/b'] }
]

describe('directord', () => {
  it('runs a scripted mission to verified and streams every event once, in order', async () => {
    const { cli } = await setup()
    const mission = await cli.call('mission.start', {
      project: 'demo',
      goal: 'Build the demo',
      tasks: twoTasks,
      providerOptions: { delayMs: 1, tasks: { a: [{ costUsd: 0.05 }] } }
    })
    const { events, reason } = await followToEnd(cli, mission.id.slice(0, 8))
    expect(reason).toBe('the mission is verified')
    const seqs = events.map((event) => event.seq)
    expect(seqs).toEqual(seqs.toSorted((x, y) => x - y))
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(events.at(-1)?.type).toBe('mission.state')

    const detail = await cli.call('mission.status', { mission: mission.id })
    expect(detail.tasks.map((task) => task.state)).toEqual(['passed', 'passed'])
    expect(detail.budget).toMatchObject({ turnsUsed: 2, usdSpent: 0.06, turnsReserved: 0 })
  })

  it('retries a failed run and a failed verdict, within the retry limit', async () => {
    const { cli } = await setup()
    const mission = await cli.call('mission.start', {
      project: 'demo',
      goal: 'Retry until it passes',
      providerOptions: {
        delayMs: 1,
        tasks: { main: [{ outcome: 'fail' }, { verdict: 'fail' }, { verdict: 'pass' }] }
      }
    })
    expect((await followToEnd(cli, mission.id)).reason).toBe('the mission is verified')
    const detail = await cli.call('mission.status', { mission: mission.id })
    expect(detail.attempts.map((attempt) => attempt.state)).toEqual([
      'failed',
      'completed',
      'completed'
    ])
  })

  it('cancels a mission and stops the run it already sent', async () => {
    const { cli, service } = await setup()
    const mission = await cli.call('mission.start', {
      project: 'demo',
      goal: 'Hang forever',
      providerOptions: { delayMs: 1, tasks: { main: [{ outcome: 'hang' }] } }
    })
    await waitForEvent(service, mission.id, 'provider.started')
    expect((await cli.call('mission.cancel', { mission: mission.id })).state).toBe('cancelled')
    await waitForEvent(service, mission.id, 'provider.failed')
    const detail = await cli.call('mission.status', { mission: mission.id })
    expect(detail.attempts[0]).toMatchObject({ state: 'failed', held: false })
  })

  it('picks up after a restart: a run the provider lost is retried, never doubled', async () => {
    const { cli, service, profileDir } = await setup()
    const mission = await cli.call('mission.start', {
      project: 'demo',
      goal: 'Survive a restart',
      providerOptions: { delayMs: 1, tasks: { main: [{ outcome: 'hang' }, {}] } }
    })
    await waitForEvent(service, mission.id, 'provider.started')
    cli.close()
    await service.stop()

    const again: RunningService = await start(profileDir)
    cleanups.push(() => again.stop())
    const next = await client(again)
    cleanups.push(() => next.close())
    expect((await followToEnd(next, mission.id)).reason).toBe('the mission is verified')
    const detail = await next.call('mission.status', { mission: mission.id })
    expect(detail.attempts.map((attempt) => [attempt.state, attempt.sendCount])).toEqual([
      ['failed', 1],
      ['completed', 1]
    ])
  })

  it('refuses a second service on the same profile', async () => {
    const { profileDir } = await setup()
    await expect(start(profileDir)).rejects.toThrow(/already running/)
  })
})
