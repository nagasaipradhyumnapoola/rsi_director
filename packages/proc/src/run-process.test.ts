import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcess } from './run-process.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const node = process.execPath
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('runProcess', () => {
  it('captures output and the exit code', async () => {
    const result = await runProcess({
      program: node,
      args: ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)']
    })
    expect(result).toMatchObject({ code: 3, stdout: 'out', stderr: 'err', timedOut: false })
  })

  it('hands over stdout line by line as it arrives', async () => {
    const lines: string[] = []
    await runProcess({
      program: node,
      args: [
        '-e',
        'process.stdout.write("a\\r\\nb"); setTimeout(() => process.stdout.write("c\\nd"), 20)'
      ],
      onStdoutLine: (line) => lines.push(line)
    })
    expect(lines).toEqual(['a', 'bc', 'd'])
  })

  it('passes input on stdin', async () => {
    const result = await runProcess({
      program: node,
      args: ['-e', 'process.stdin.pipe(process.stdout)'],
      input: 'hello'
    })
    expect(result.stdout).toBe('hello')
  })

  it('keeps only the end of a long output', async () => {
    const result = await runProcess({
      program: node,
      args: ['-e', 'process.stdout.write("a".repeat(5000) + "END")'],
      maxOutputBytes: 100
    })
    expect(result.truncated).toBe(true)
    expect(result.stdout).toHaveLength(100)
    expect(result.stdout.endsWith('END')).toBe(true)
  })

  it('ends the whole tree on timeout, grandchildren included', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-proc-'))
    dirs.push(dir)
    const marker = join(dir, 'grandchild-survived')
    // The child starts a grandchild that would write the marker after two seconds, then hangs.
    const grandchild = `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(marker)}, "x"), 2000)`
    const child = [
      'const { spawn } = require("child_process")',
      `spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" })`,
      'setInterval(() => {}, 1000)'
    ].join(';')
    const result = await runProcess({ program: node, args: ['-e', child], timeoutMs: 500 })
    expect(result.timedOut).toBe(true)
    expect(result.durationMs).toBeLessThan(10_000)
    await wait(3_000)
    expect(existsSync(marker)).toBe(false)
  })

  it('ends the tree when aborted', async () => {
    const controller = new AbortController()
    const running = runProcess({
      program: node,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      signal: controller.signal
    })
    await wait(200)
    controller.abort()
    const result = await running
    expect(result.aborted).toBe(true)
    expect(result.code).not.toBe(0)
  })

  it.runIf(process.platform === 'win32')(
    'runs a .cmd program with spaces and & in its arguments intact',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'director proc '))
      dirs.push(dir)
      writeFileSync(join(dir, 'echo-args.cmd'), '@echo off\r\necho "%~1" "%~2"\r\n')
      const result = await runProcess({
        program: join(dir, 'echo-args.cmd'),
        args: ['a b&c', 'x']
      })
      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe('"a b&c" "x"')
    }
  )

  it('rejects when the program does not exist', async () => {
    await expect(
      runProcess({ program: 'director-no-such-program', env: { PATH: tmpdir() } })
    ).rejects.toThrow(/not found on PATH/)
  })
})
