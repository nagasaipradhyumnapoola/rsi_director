import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CommandNotFoundError, resolveCommand, UnsafeArgumentError } from './resolve-command.js'
import { TailBuffer } from './tail-buffer.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'director-resolve-'))
  dirs.push(dir)
  return dir
}

const isWindows = process.platform === 'win32'
const exe = isWindows ? '.exe' : ''

describe('resolveCommand', () => {
  it('finds a program on PATH', async () => {
    const bin = tempDir()
    writeFileSync(join(bin, `tool${exe}`), '')
    const launch = await resolveCommand('tool', ['--version'], { PATH: bin, PATHEXT: '.exe' })
    expect(launch).toEqual({ file: join(bin, `tool${exe}`), args: ['--version'], verbatim: false })
  })

  it('never looks in the current folder or in relative PATH entries', async () => {
    const here = tempDir()
    writeFileSync(join(here, `tool${exe}`), '')
    const previous = process.cwd()
    process.chdir(here)
    try {
      await expect(resolveCommand('tool', [], { PATH: '.', PATHEXT: '.exe' })).rejects.toThrow(
        CommandNotFoundError
      )
    } finally {
      process.chdir(previous)
    }
  })

  it('refuses a relative path', async () => {
    await expect(resolveCommand('./tool', [], { PATH: tempDir() })).rejects.toThrow(/relative/)
  })

  it.runIf(isWindows)('runs a .cmd through cmd.exe with every part quoted', async () => {
    const bin = tempDir()
    mkdirSync(join(bin, 'sub dir'))
    const shim = join(bin, 'sub dir', 'agent.cmd')
    writeFileSync(shim, '@echo off\r\n')
    const env = { PATH: join(bin, 'sub dir'), PATHEXT: '.exe;.cmd', SystemRoot: 'C:\\Windows' }
    const launch = await resolveCommand('agent', ['--model', 'a b&c'], env)
    expect(launch.file).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(launch.verbatim).toBe(true)
    expect(launch.args).toEqual(['/d', '/s', '/c', `""${shim}" "--model" "a b&c""`])
  })

  it.runIf(isWindows)('refuses what cmd.exe would expand inside quotes', async () => {
    const bin = tempDir()
    writeFileSync(join(bin, 'agent.cmd'), '')
    const env = { PATH: bin, PATHEXT: '.CMD' }
    await Promise.all(
      ['%PATH%', 'wow!', 'say "hi"', 'two\nlines'].map((bad) =>
        expect(resolveCommand('agent', [bad], env)).rejects.toThrow(UnsafeArgumentError)
      )
    )
  })
})

describe('TailBuffer', () => {
  it('keeps the newest bytes across chunks', () => {
    const buffer = new TailBuffer(5)
    buffer.push(Buffer.from('abc'))
    buffer.push(Buffer.from('defg'))
    expect(buffer.text()).toBe('cdefg')
    expect(buffer.truncated).toBe(true)
  })

  it('reports nothing dropped when it fits', () => {
    const buffer = new TailBuffer(10)
    buffer.push(Buffer.from('abc'))
    expect(buffer.truncated).toBe(false)
  })
})
