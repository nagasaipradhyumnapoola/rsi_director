import { spawn } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureProfile, profileLocation } from '@director/profile'
import { DirectorClient, PROTOCOL_VERSION, readServiceFile } from '@director/protocol'

/** Starts a profile's service in the background; resolves once it is launched, not ready. */
export type SpawnService = (profileDir: string) => Promise<void>

const STARTUP_MS = 15_000

async function tryConnect(profileDir: string): Promise<DirectorClient | null> {
  const file = await readServiceFile(profileDir)
  if (!file) {
    return null
  }
  try {
    return await DirectorClient.connect(
      file.endpoint,
      { token: file.token, client: 'cli', protocol: PROTOCOL_VERSION },
      2_000
    )
  } catch {
    return null
  }
}

/** Launches directord detached from this terminal, logging to the profile's directord.log. */
export const spawnDetached: SpawnService = async (profileDir) => {
  await ensureProfile(profileDir)
  const main = fileURLToPath(import.meta.resolve('@director/directord/main'))
  const log = openSync(join(profileDir, 'directord.log'), 'a', 0o600)
  try {
    const child = spawn(process.execPath, [main, '--profile', profileDir], {
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true
    })
    child.unref()
  } finally {
    closeSync(log)
  }
}

/**
 * Connects to the profile's service, starting it when none answers. Every command but doctor goes
 * through here, so the CLI never touches the database itself.
 */
export async function openClient(
  env: NodeJS.ProcessEnv,
  spawnService: SpawnService = spawnDetached,
  start = true
): Promise<DirectorClient | null> {
  const { dir } = profileLocation(env)
  const running = await tryConnect(dir)
  if (running || !start) {
    return running
  }
  await spawnService(dir)
  return waitForService(dir, Date.now() + STARTUP_MS)
}

async function waitForService(dir: string, deadline: number): Promise<DirectorClient> {
  const client = await tryConnect(dir)
  if (client) {
    return client
  }
  if (Date.now() > deadline) {
    throw new Error(
      `The Director service did not start within ${STARTUP_MS / 1000} s. See ${join(dir, 'directord.log')}.`
    )
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
  return waitForService(dir, deadline)
}
