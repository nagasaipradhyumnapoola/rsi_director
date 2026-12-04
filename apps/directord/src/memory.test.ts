import { afterEach, describe, expect, it } from 'vitest'
import { cleanUp, client, followToEnd, scratch, start } from './test-support.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

async function setup() {
  const dirs = scratch()
  cleanups.push(dirs.cleanup)
  const service = await start(dirs.profileDir)
  cleanups.push(() => service.stop())
  const terminal = await client(service)
  const desktop = await client(service, true)
  cleanups.push(
    () => terminal.close(),
    () => desktop.close()
  )
  await terminal.call('project.add', { path: dirs.repo, name: 'demo' })
  return { service, terminal, desktop }
}

describe('project memory in the service', () => {
  it('lets only a person change memory', async () => {
    const { terminal, desktop } = await setup()
    const add = { project: 'demo', kind: 'convention' as const, text: 'Use pnpm' }
    await expect(terminal.call('memory.add', add)).rejects.toThrow(/person/)
    const entry = await desktop.call('memory.add', add)
    await expect(terminal.call('memory.forget', { id: entry.id })).rejects.toThrow(/person/)
    await expect(terminal.call('memory.pin', { id: entry.id, pinned: true })).rejects.toThrow(
      /person/
    )
    expect(await terminal.call('memory.list', { project: 'demo' })).toHaveLength(1)
  })

  it('starts tasks with a pack of active memory and proposes what a mission learned', async () => {
    const { service, terminal, desktop } = await setup()
    await desktop.call('memory.add', {
      project: 'demo',
      kind: 'pitfall',
      text: 'The health check must not touch the database'
    })
    const mission = await terminal.call('mission.start', {
      project: 'demo',
      goal: 'Add a health check',
      providerOptions: { tasks: { main: [{ summary: 'Added GET /health returning ok.' }] } }
    })
    const { reason } = await followToEnd(terminal, mission.id)
    expect(reason).toMatch(/verified/)
    const row = service.engine.db.get(
      'SELECT request FROM attempts WHERE mission_id = ?',
      mission.id
    )
    const request = JSON.parse(String(row?.request)) as { contextPack: { text: string } | null }
    expect(request.contextPack?.text).toContain('The health check must not touch the database')

    const proposed = await terminal.call('memory.list', { project: 'demo', states: ['proposed'] })
    expect(proposed.map((item) => item.text)).toEqual([
      'Add a health check: Added GET /health returning ok.'
    ])
    // A proposal reaches no prompt until a person accepts it.
    const pack = await terminal.call('memory.pack', { project: 'demo', title: 'health check' })
    expect(pack?.text).not.toContain('GET /health')
    await expect(terminal.call('memory.accept', { id: proposed[0]?.id ?? '' })).rejects.toThrow(
      /person/
    )
    await desktop.call('memory.accept', { id: proposed[0]?.id ?? '' })
    const after = await terminal.call('memory.pack', { project: 'demo', title: 'health check' })
    expect(after?.text).toContain('GET /health')
  })
})
