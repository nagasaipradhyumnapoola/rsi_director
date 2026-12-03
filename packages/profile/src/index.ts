import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export type ProfileLocation = {
  dir: string
  /** Why this folder: the environment variable that named it, or the platform default. */
  source: 'DIRECTOR_HOME' | 'default'
}

/**
 * The folder a profile keeps its database, worktrees and logs in. `DIRECTOR_HOME` overrides the
 * platform default, which follows each platform's convention for per-user application state.
 */
export function profileLocation(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): ProfileLocation {
  const override = env.DIRECTOR_HOME?.trim()
  if (override) {
    if (!isAbsolute(override)) {
      throw new Error(`DIRECTOR_HOME must be an absolute path, not ${override}.`)
    }
    return { dir: override, source: 'DIRECTOR_HOME' }
  }
  return { dir: defaultDir(env, platform, home), source: 'default' }
}

function defaultDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA
    return join(local && isAbsolute(local) ? local : join(home, 'AppData', 'Local'), 'Director')
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Director')
  }
  const state = env.XDG_STATE_HOME
  return join(state && isAbsolute(state) ? state : join(home, '.local', 'state'), 'director')
}

/** Creates the profile folder, readable only by the user, and proves it can be written. */
export async function ensureProfile(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const probe = join(dir, `.write-probe-${randomUUID()}`)
  await writeFile(probe, '')
  await rm(probe, { force: true })
}
