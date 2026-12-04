import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type RunningService } from '@director/directord'
import { afterEach, describe, expect, it } from 'vitest'
import { EXIT, runCli, type Io } from './cli.js'

const KEY = 'sk-test-abcdef0123456789'
let service: RunningService | null = null
let dir = ''
afterEach(async () => {
  await service?.stop()
  service = null
  rmSync(dir, { recursive: true, force: true })
})

function workspace() {
  dir = mkdtempSync(join(tmpdir(), 'director-cli-rsi-'))
  mkdirSync(join(dir, 'repo'))
  execFileSync('git', ['init', '-q', join(dir, 'repo')])
  const keys = new Map<string, string>()
  const io = (out: string[], err: string[]): Io => ({
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    env: { DIRECTOR_HOME: join(dir, 'profile') },
    cwd: dir,
    readCode: async () => 'NOTACODE',
    readSecret: async () => KEY,
    spawnService: async (profileDir) => {
      service = await startService({
        profileDir,
        sweepMs: 50,
        credentials: {
          set: async (account, secret) => void keys.set(account, secret),
          get: async (account) => keys.get(account) ?? null,
          remove: async (account) => void keys.delete(account)
        }
      })
    }
  })
  const run = async (...argv: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, io(out, err))
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  return { run, keys }
}

describe('director self-improvement commands', () => {
  it('shows the reasoner and policies, and keeps changes for a person', async () => {
    const { run, keys } = workspace()
    const status = await run('reasoner')
    expect(status.out).toContain('Reasoner: off, anthropic')
    expect(status.out).toContain('Active policy: v0')
    expect((await run('policy')).out).toContain('v0  active')

    const key = await run('reasoner', 'key', 'anthropic')
    expect(key.code).toBe(EXIT.problem)
    expect(key.err).toMatch(/Only a person/)
    expect(key.err).not.toContain(KEY)
    expect(keys.size).toBe(0)

    writeFileSync(join(dir, 'patch.json'), JSON.stringify({ notes: ['Test first'] }))
    const candidate = await run('policy', 'candidate', 'patch.json', 'try it')
    expect(candidate.err).toMatch(/Only a person/)
    expect((await run('proposals')).out).toBe('No open proposals.')
    expect((await run('policy', 'stats', '--json')).out).toBe('[]')
  })
})
