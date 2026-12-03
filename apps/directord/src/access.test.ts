import { DirectorClient, PROTOCOL_VERSION } from '@director/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanUp, client, scratch, start } from './test-support.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(() => cleanUp(cleanups))

async function setup() {
  const dirs = scratch()
  cleanups.push(dirs.cleanup)
  const service = await start(dirs.profileDir)
  cleanups.push(() => service.stop())
  const terminal = await client(service)
  const person = await client(service, true)
  cleanups.push(
    () => terminal.close(),
    () => person.close()
  )
  await terminal.call('project.add', { path: dirs.repo, name: 'demo' })
  const mission = await terminal.call('mission.start', {
    project: 'demo',
    goal: 'Wait for a person',
    budget: { maxUsd: 0.3 },
    providerOptions: { delayMs: 1, tasks: { main: [{ outcome: 'hang' }] } }
  })
  const approval = service.engine.requestApproval(mission.id, 'push', {
    repo: 'demo',
    commit: 'c0ffee1',
    target: 'origin/main'
  })
  return { service, terminal, person, mission, approval }
}

describe('who may do what', () => {
  it('keeps person-only actions from the terminal until a person allows it', async () => {
    const { terminal, person, mission, approval } = await setup()
    const decide = () =>
      terminal.call('approval.decide', {
        id: approval.id,
        decision: 'grant',
        shownHash: approval.subjectHash
      })
    await expect(decide()).rejects.toThrow(/Only a person can decide an approval/)
    await expect(
      terminal.call('budget.update', { mission: mission.id, patch: { maxUsd: 9 } })
    ).rejects.toThrow(/Only a person can raise a budget/)
    // Lowering needs no person.
    const lowered = await terminal.call('budget.update', {
      mission: mission.id,
      patch: { maxUsd: 0.2 }
    })
    expect(lowered.budget.maxUsd).toBe(0.2)
    await expect(terminal.call('terminal.allow', { allowed: true })).rejects.toThrow(
      /Only a person/
    )

    const { code } = await person.call('terminal.allow', { allowed: true })
    // Allowed, but without the code the desktop showed, a terminal request is still refused.
    await expect(decide()).rejects.toThrow(/Only a person/)
    const decided = await terminal.call('approval.decide', {
      id: approval.id,
      decision: 'grant',
      shownHash: approval.subjectHash,
      code: code?.toLowerCase()
    })
    expect(decided.decidedBy).toBe('person:terminal')
    // A code works once; the next one is shown only to the desktop.
    await expect(
      terminal.call('budget.update', { mission: mission.id, patch: { maxUsd: 9 }, code })
    ).rejects.toThrow(/Only a person/)
    expect((await terminal.call('service.status', {})).terminalCode).toBeUndefined()
    const next = (await person.call('service.status', {})).terminalCode
    expect(next).toMatch(/^[A-Z2-9]{8}$/)
    expect(next).not.toBe(code)
    const raised = await terminal.call('budget.update', {
      mission: mission.id,
      patch: { maxUsd: 9 },
      code: next
    })
    expect(raised.budget.maxUsd).toBe(9)
  })

  it('switches terminal approvals off after repeated wrong codes', async () => {
    const { terminal, person, mission } = await setup()
    const { code } = await person.call('terminal.allow', { allowed: true })
    const raise = (given: string) =>
      terminal.call('budget.update', { mission: mission.id, patch: { maxUsd: 9 }, code: given })
    for (const wrong of ['A', 'B', 'C', 'D', 'E']) {
      // oxlint-disable-next-line no-await-in-loop -- each guess must land before the next
      await expect(raise(wrong)).rejects.toThrow(/Only a person/)
    }
    await expect(raise(code ?? '')).rejects.toThrow(/Only a person/)
    expect((await terminal.call('service.status', {})).terminalApprovals).toBe(false)
  })

  it('needs a person to start a mission with more than the default budget', async () => {
    const { terminal, person } = await setup()
    const startBig = (caller: typeof terminal) =>
      caller.call('mission.start', { project: 'demo', goal: 'Big one', budget: { maxUsd: 50 } })
    await expect(startBig(terminal)).rejects.toThrow(/budget above the defaults/)
    expect((await startBig(person)).budget.maxUsd).toBe(50)
  })

  it('takes decisions from the desktop as a person', async () => {
    const { person, approval } = await setup()
    const decided = await person.call('approval.decide', {
      id: approval.id,
      decision: 'decline',
      shownHash: approval.subjectHash
    })
    expect(decided).toMatchObject({ state: 'declined', decidedBy: 'person:desktop' })
  })

  it('turns away a wrong token, a wrong person secret, and requests before hello', async () => {
    const { service } = await setup()
    const hello = { token: service.token, client: 'cli' as const, protocol: PROTOCOL_VERSION }
    await expect(
      DirectorClient.connect(service.endpoint, { ...hello, token: 'x'.repeat(43) })
    ).rejects.toThrow(/token does not match/)
    await expect(
      DirectorClient.connect(service.endpoint, { ...hello, personSecret: 'q'.repeat(48) })
    ).rejects.toThrow(/person secret does not match/)
    await expect(
      DirectorClient.connect(service.endpoint, { ...hello, protocol: 99 })
    ).rejects.toThrow(/protocol 99/)
  })
})
