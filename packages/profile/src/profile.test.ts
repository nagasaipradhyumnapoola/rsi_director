import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureProfile, profileLocation } from './index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('profileLocation', () => {
  const home = join(tmpdir(), 'home')

  it('honours DIRECTOR_HOME', () => {
    const dir = join(tmpdir(), 'custom-profile')
    expect(profileLocation({ DIRECTOR_HOME: dir }, 'linux', home)).toEqual({
      dir,
      source: 'DIRECTOR_HOME'
    })
  })

  it('refuses a relative DIRECTOR_HOME', () => {
    expect(() => profileLocation({ DIRECTOR_HOME: 'profile' }, 'linux', home)).toThrow(/absolute/)
  })

  it('follows each platform convention', () => {
    expect(profileLocation({}, 'darwin', home).dir).toBe(
      join(home, 'Library', 'Application Support', 'Director')
    )
    expect(profileLocation({}, 'linux', home).dir).toBe(join(home, '.local', 'state', 'director'))
    expect(profileLocation({}, 'win32', home).dir).toBe(join(home, 'AppData', 'Local', 'Director'))
  })

  it('ignores relative platform variables', () => {
    expect(profileLocation({ XDG_STATE_HOME: 'state' }, 'linux', home).dir).toBe(
      join(home, '.local', 'state', 'director')
    )
  })
})

describe('ensureProfile', () => {
  it('creates the folder and leaves nothing behind', async () => {
    const root = mkdtempSync(join(tmpdir(), 'director-profile-'))
    dirs.push(root)
    const dir = join(root, 'nested', 'profile')
    await ensureProfile(dir)
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(dir)).toEqual([])
  })
})
