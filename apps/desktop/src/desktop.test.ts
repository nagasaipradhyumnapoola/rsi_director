import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ServiceAlreadyRunning, startService, type RunningService } from '@director/directord'
import { DirectorClient, PROTOCOL_VERSION, readServiceFile } from '@director/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { Bridge, type Outbound } from './bridge.js'
import { connectAsPerson, newPersonSecret, type LaunchService } from './service.js'

const services: RunningService[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'director-desktop-'))
  dirs.push(dir)
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  return { profileDir: join(dir, 'profile'), repo }
}

/**
 * Starts the service in this process, as the desktop would start it with --person-stdin. A
 * service stopped in this same process may hold its pipe a moment longer, so it tries again.
 */
async function startHere(profileDir: string, secret: string, tries = 50): Promise<void> {
  try {
    services.push(await startService({ profileDir, personSecret: secret, sweepMs: 50 }))
  } catch (error) {
    if (tries <= 0 || !(error instanceof ServiceAlreadyRunning)) {
      throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    await startHere(profileDir, secret, tries - 1)
  }
}
const launchHere: LaunchService = (profileDir, secret) => startHere(profileDir, secret)

async function terminalClient(profileDir: string) {
  const file = await readServiceFile(profileDir)
  return DirectorClient.connect(file?.endpoint ?? '', {
    token: file?.token ?? '',
    client: 'cli',
    protocol: PROTOCOL_VERSION
  })
}

describe('desktop bridge', () => {
  it('starts the service as the person and hashes approvals for the window', async () => {
    const { profileDir, repo } = scratch()
    const secret = newPersonSecret()
    expect(secret.length).toBeGreaterThanOrEqual(43)
    const { client, person } = await connectAsPerson(profileDir, secret, launchHere)
    expect(person).toBe(true)
    const sent: Outbound[] = []
    const bridge = new Bridge(client, (message) => sent.push(message))
    await bridge.handle(JSON.stringify({ id: 1, method: 'hello', params: {} }))
    await bridge.handle(JSON.stringify({ id: 2, method: 'project.add', params: { path: repo } }))
    await bridge.handle(
      JSON.stringify({ id: 3, method: 'mission.start', params: { project: 'repo', goal: 'Go' } })
    )
    const started = sent.find((item) => 'id' in item && item.id === 3)
    const missionId = started && 'result' in started ? (started.result as { id: string }).id : ''
    await bridge.handle(
      JSON.stringify({ id: 4, method: 'mission.status', params: { mission: missionId } })
    )
    await bridge.handle(JSON.stringify({ id: 5, follow: missionId }))
    expect(sent.find((item) => 'id' in item && item.id === 1)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/cannot call hello/)
    })
    expect(sent.find((item) => 'id' in item && item.id === 4)).toMatchObject({
      ok: true,
      result: { approvals: [] }
    })
    await expect.poll(() => sent.some((item) => 'push' in item && item.push === 'ended')).toBe(true)
    expect(sent.some((item) => 'push' in item && item.push === 'event')).toBe(true)
    await bridge.close()
  })

  it('takes over an idle service the terminal started, but not a busy one', async () => {
    const idle = scratch()
    services.push(await startService({ profileDir: idle.profileDir, sweepMs: 50 }))
    const taken = await connectAsPerson(idle.profileDir, newPersonSecret(), launchHere)
    expect(taken.person).toBe(true)
    taken.client.close()

    const busy = scratch()
    services.push(await startService({ profileDir: busy.profileDir, sweepMs: 50 }))
    const terminal = await terminalClient(busy.profileDir)
    await terminal.call('project.add', { path: busy.repo })
    await terminal.call('mission.start', {
      project: 'repo',
      goal: 'Wait',
      providerOptions: { tasks: { main: [{ outcome: 'hang' }] } }
    })
    terminal.close()
    const kept = await connectAsPerson(busy.profileDir, newPersonSecret(), launchHere)
    expect(kept.person).toBe(false)
    kept.client.close()
  })
})
