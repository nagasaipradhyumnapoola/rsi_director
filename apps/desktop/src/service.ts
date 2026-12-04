import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { ensureProfile } from '@director/profile'
import { DirectorClient, PROTOCOL_VERSION, readServiceFile } from '@director/protocol'

/** A fresh secret for each launch of the desktop. It lives only in memory and in a pipe. */
export const newPersonSecret = (): string => randomBytes(32).toString('base64url')

/** Starts the profile's service with the person secret on its stdin; resolves once launched. */
export type LaunchService = (profileDir: string, secret: string) => Promise<void>

export type Connection = {
  client: DirectorClient
  /** False when a service started without this desktop's secret is still busy with missions. */
  person: boolean
}

const STARTUP_MS = 15_000

/** Whether another process with this ID still runs. This process never counts. */
function alive(pid: number): boolean {
  if (pid === process.pid) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Connects with the secret, or, when the service refuses it (it was started without this
 * desktop's secret), without one, so a running service is still found.
 */
async function tryConnect(profileDir: string, secret: string): Promise<DirectorClient | null> {
  const file = await readServiceFile(profileDir)
  if (!file) {
    return null
  }
  const hello = { token: file.token, client: 'desktop' as const, protocol: PROTOCOL_VERSION }
  try {
    return await DirectorClient.connect(file.endpoint, { ...hello, personSecret: secret }, 2_000)
  } catch {
    return DirectorClient.connect(file.endpoint, hello, 2_000).catch(() => null)
  }
}

async function waitFor<T>(
  probe: () => Promise<T | null>,
  deadline: number,
  what: string
): Promise<T> {
  const found = await probe()
  if (found) {
    return found
  }
  if (Date.now() > deadline) {
    throw new Error(`Timed out waiting for ${what}.`)
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
  return waitFor(probe, deadline, what)
}

/** Launches directord detached, handing it the secret over stdin and nothing else. */
export function launcher(directordMain: string): LaunchService {
  return async (profileDir, secret) => {
    await ensureProfile(profileDir)
    const log = openSync(join(profileDir, 'directord.log'), 'a', 0o600)
    try {
      const child = spawn(
        process.execPath,
        [directordMain, '--profile', profileDir, '--person-stdin'],
        { detached: true, stdio: ['pipe', log, log], windowsHide: true }
      )
      child.stdin?.end(`${secret}\n`)
      child.unref()
    } finally {
      closeSync(log)
    }
  }
}

/**
 * Connects to the profile's service as the person. A service the CLI started has no secret, so
 * the desktop restarts it with its own, but only when no mission has work in flight: stopping
 * then would lose the agents' runs. Otherwise it connects without person rights and says so.
 */
export async function connectAsPerson(
  profileDir: string,
  secret: string,
  launch: LaunchService,
  restartBusy = false
): Promise<Connection> {
  const existing = await tryConnect(profileDir, secret)
  if (existing?.hello?.channel === 'person') {
    return { client: existing, person: true }
  }
  if (existing) {
    const status = await existing.call('service.status', {})
    if (status.activeMissions > 0 && !restartBusy) {
      return { client: existing, person: false }
    }
    await existing.call('service.stop', {})
    existing.close()
    // Its lock is free only once the process is gone, which can be after its service file is.
    await waitFor(
      async () => ((await readServiceFile(profileDir)) || alive(status.pid) ? null : true),
      Date.now() + STARTUP_MS,
      'the running service to stop'
    )
  }
  await launch(profileDir, secret)
  const client = await waitFor(
    () => tryConnect(profileDir, secret),
    Date.now() + STARTUP_MS,
    `the Director service; see ${join(profileDir, 'directord.log')}`
  )
  return { client, person: client.hello?.channel === 'person' }
}
