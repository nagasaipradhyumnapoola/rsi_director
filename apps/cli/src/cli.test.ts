import { describe, expect, it } from 'vitest'
import { EXIT, runCli, type Io } from './cli.js'
import type { DoctorDeps, DoctorReport } from './commands/doctor.js'
import { VERSION } from './version.js'

function healthy(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    nodeVersion: 'v24.1.0',
    hasSqlite: async () => true,
    version: async (program) =>
      ({ git: 'git version 2.53.0.windows.1', claude: '2.1.0 (Claude Code)' })[program] ?? null,
    profile: async () => ({ dir: '/home/me/.local/state/director', error: null }),
    ...overrides
  }
}

async function run(argv: string[], doctorDeps: DoctorDeps = healthy()) {
  const out: string[] = []
  const err: string[] = []
  const io: Io = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    env: {},
    doctorDeps
  }
  const code = await runCli(argv, io)
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('director', () => {
  it('prints help by default', async () => {
    const result = await run([])
    expect(result.code).toBe(EXIT.ok)
    expect(result.out).toContain('Usage: director <command>')
  })

  it('prints the version', async () => {
    expect((await run(['version'])).out).toBe(VERSION)
    expect(JSON.parse((await run(['--version', '--json'])).out)).toEqual({ version: VERSION })
  })

  it('rejects unknown commands and options as usage errors', async () => {
    expect((await run(['launch'])).code).toBe(EXIT.usage)
    expect((await run(['doctor', '--nope'])).code).toBe(EXIT.usage)
    expect((await run(['doctor', 'extra'])).code).toBe(EXIT.usage)
  })
})

describe('director doctor', () => {
  it('passes when required tools are present, warning about missing agent CLIs', async () => {
    const result = await run(['doctor', '--json'])
    const report = JSON.parse(result.out) as DoctorReport
    expect(result.code).toBe(EXIT.ok)
    expect(report.ok).toBe(true)
    const status = Object.fromEntries(report.checks.map((check) => [check.name, check.status]))
    expect(status).toEqual({
      node: 'ok',
      sqlite: 'ok',
      git: 'ok',
      profile: 'ok',
      claude: 'ok',
      codex: 'warn',
      opencode: 'warn'
    })
  })

  it('fails without git', async () => {
    const result = await run(['doctor'], healthy({ version: async () => null }))
    expect(result.code).toBe(EXIT.problem)
    expect(result.out).toMatch(/fail\s+git\s+not found on PATH/)
    expect(result.out).toContain('Fix the failed checks above')
  })

  it('fails on an old git or Node', async () => {
    const oldGit = await run(
      ['doctor', '--json'],
      healthy({ version: async () => 'git version 2.25.1' })
    )
    expect(oldGit.code).toBe(EXIT.problem)
    const oldNode = await run(['doctor', '--json'], healthy({ nodeVersion: 'v22.12.0' }))
    expect(oldNode.code).toBe(EXIT.problem)
  })

  it('fails when the profile folder cannot be written', async () => {
    const result = await run(
      ['doctor'],
      healthy({
        profile: async () => ({ dir: '/ro/director', error: 'EACCES: permission denied' })
      })
    )
    expect(result.code).toBe(EXIT.problem)
    expect(result.out).toContain('/ro/director: EACCES')
  })

  it('reminds about plan terms when an agent CLI is present', async () => {
    expect((await run(['doctor'])).out).toContain('Confirm your plan allows automated use')
  })
})
