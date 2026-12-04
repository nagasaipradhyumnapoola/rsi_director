import { MemoryCredentialStore } from '@director/rsi'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanUp, client, followToEnd, scratch, start } from './test-support.js'

const KEY = 'sk-ant-test-0123456789abcdef'
const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

const reply = {
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        proposals: [
          {
            summary: 'Name the endpoint in the handoff',
            rationale: 'Reviewers looked for it',
            patch: { notes: ['Name every endpoint you add in the handoff'] }
          }
        ]
      })
    }
  ],
  usage: { input_tokens: 500, output_tokens: 100 }
}

async function setup() {
  const dirs = scratch()
  cleanups.push(dirs.cleanup)
  const credentials = new MemoryCredentialStore()
  const requests: string[] = []
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    requests.push(String(init.body))
    return new Response(JSON.stringify(reply), { status: 200 })
  }) as typeof fetch
  const service = await start(dirs.profileDir, { credentials, reasonerDeps: { fetch: fetchImpl } })
  cleanups.push(() => service.stop())
  const terminal = await client(service)
  const desktop = await client(service, true)
  cleanups.push(
    () => terminal.close(),
    () => desktop.close()
  )
  await terminal.call('project.add', { path: dirs.repo, name: 'demo' })
  return { service, terminal, desktop, credentials, requests }
}

const until = async (check: () => boolean, ms = 5_000): Promise<void> => {
  if (check()) {
    return
  }
  if (ms <= 0) {
    throw new Error('timed out')
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
  await until(check, ms - 20)
}

describe('self-improvement in the service', () => {
  it('keeps the reasoner, its key and policies a person matter', async () => {
    const { terminal, desktop, credentials } = await setup()
    const person = /person/
    await expect(
      terminal.call('reasoner.configure', { config: { enabled: true } })
    ).rejects.toThrow(person)
    await expect(
      terminal.call('reasoner.setKey', { route: 'anthropic', key: KEY })
    ).rejects.toThrow(person)
    await expect(
      terminal.call('policy.candidate', { patch: { notes: ['x'] }, note: 'n' })
    ).rejects.toThrow(person)
    await expect(terminal.call('policy.promote', { id: 'v0' })).rejects.toThrow(person)
    await expect(terminal.call('policy.rollback', {})).rejects.toThrow(person)

    await desktop.call('reasoner.setKey', { route: 'anthropic', key: KEY })
    expect(await credentials.get('reasoner.anthropic')).toBe(KEY)
    const status = await terminal.call('reasoner.status', {})
    expect(status.keys).toMatchObject({ anthropic: true, openai: false })
    expect(JSON.stringify(status)).not.toContain(KEY)
    await expect(desktop.call('reasoner.setKey', { route: 'shell', key: KEY })).rejects.toThrow(
      /Keys are for/
    )
  })

  it('reviews a settled mission into proposals that change nothing until accepted', async () => {
    const { service, terminal, desktop, requests } = await setup()
    await desktop.call('reasoner.setKey', { route: 'anthropic', key: KEY })
    await desktop.call('reasoner.configure', {
      config: { enabled: true, route: { kind: 'anthropic', model: 'claude-haiku-5-5' } }
    })
    const mission = await terminal.call('mission.start', {
      project: 'demo',
      goal: 'Add a health check',
      providerOptions: { tasks: { main: [{ summary: 'Added GET /health.' }] } }
    })
    expect(mission.policyVersion).toBe('v0')
    await followToEnd(terminal, mission.id)
    await until(() => service.engine.improvement.listProposals('open').length === 1)
    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toContain(KEY)

    const [proposal] = await terminal.call('proposal.list', { state: 'open' })
    await expect(terminal.call('proposal.accept', { id: proposal?.id ?? '' })).rejects.toThrow(
      /person/
    )
    const accepted = await desktop.call('proposal.accept', { id: proposal?.id ?? '' })
    expect(accepted.policyVersion).toBe('v1')
    expect((await terminal.call('reasoner.status', {})).activePolicy).toBe('v0')

    const replay = (await terminal.call('policy.replay', { mission: mission.id, id: 'v1' })) as {
      tasks: Array<{ after: string }>
    }
    expect(replay.tasks[0]?.after).toContain('Name every endpoint')

    // Trying a candidate is a person's experiment; promoting and rolling back too.
    const goal = { project: 'demo', goal: 'Again', policy: 'v1' }
    await expect(terminal.call('mission.start', goal)).rejects.toThrow(/person/)
    expect((await desktop.call('mission.start', goal)).policyVersion).toBe('v1')
    await desktop.call('policy.promote', { id: 'v1' })
    expect(
      (await terminal.call('mission.start', { project: 'demo', goal: 'Third' })).policyVersion
    ).toBe('v1')
    expect((await desktop.call('policy.rollback', {})).id).toBe('v0')
    const stats = await terminal.call('policy.stats', {})
    expect(stats.map((row) => row.policyVersion)).toEqual(['v0', 'v1'])
  })
})
