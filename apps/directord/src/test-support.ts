import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MissionEvent } from '@director/core'
import { DirectorClient, PROTOCOL_VERSION } from '@director/protocol'
import { MemoryCredentialStore } from '@director/rsi'
import { startService, type RunningService, type ServiceOptions } from './service.js'

export const PERSON_SECRET = 'p'.repeat(48)

/** A throwaway profile and project folder, removed by `cleanup`. */
export function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'directord-'))
  const profileDir = join(dir, 'profile')
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  return { dir, profileDir, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

export function start(profileDir: string, options: Partial<ServiceOptions> = {}) {
  // Tests never touch the machine's credential store.
  return startService({
    profileDir,
    personSecret: PERSON_SECRET,
    sweepMs: 50,
    credentials: new MemoryCredentialStore(),
    ...options
  })
}

export function client(service: RunningService, person = false): Promise<DirectorClient> {
  return DirectorClient.connect(service.endpoint, {
    token: service.token,
    client: person ? 'desktop' : 'cli',
    protocol: PROTOCOL_VERSION,
    ...(person ? { personSecret: PERSON_SECRET } : {})
  })
}

/** Follows a mission from the start until it settles. */
export async function followToEnd(
  connection: DirectorClient,
  mission: string
): Promise<{ events: MissionEvent[]; reason: string }> {
  const events: MissionEvent[] = []
  const reason = await new Promise<string>((resolve) => {
    void connection.follow(mission, 0, (event) => events.push(event), resolve)
  })
  return { events, reason }
}

/** Waits until a mission has an event of this type. */
export async function waitForEvent(
  service: RunningService,
  missionId: string,
  type: string,
  timeoutMs = 5_000
): Promise<void> {
  if (service.engine.countEvents(missionId, type) > 0) {
    return
  }
  if (timeoutMs <= 0) {
    throw new Error(`no ${type} event in time`)
  }
  await new Promise((resolve) => setTimeout(resolve, 10))
  await waitForEvent(service, missionId, type, timeoutMs - 10)
}

/** Runs cleanups last-registered first, one after another. */
export function cleanUp(cleanups: Array<() => Promise<void> | void>): Promise<void> {
  return cleanups
    .splice(0)
    .toReversed()
    .reduce<Promise<void>>(
      (chain, cleanup) =>
        chain.then(async () => {
          await cleanup()
        }),
      Promise.resolve()
    )
}
