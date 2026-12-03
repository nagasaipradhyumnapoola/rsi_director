import { spawn } from 'node:child_process'
import { killTree } from './kill-tree.js'
import { LineSplitter } from './line-splitter.js'
import { resolveCommand } from './resolve-command.js'
import { TailBuffer } from './tail-buffer.js'

export type RunSpec = {
  /** A bare program name looked up on PATH, or an absolute path. Never a shell command line. */
  program: string
  args?: readonly string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Ends the whole process tree after this long. Default: 10 minutes. */
  timeoutMs?: number
  /** Bytes of each of stdout and stderr kept, counted from the end. Default: 1 MiB. */
  maxOutputBytes?: number
  /** Written to stdin, which is then closed. Without it stdin is empty. */
  input?: string
  /** Aborting ends the whole process tree. */
  signal?: AbortSignal
  /** Called with each complete line of stdout as it arrives, without its line ending. */
  onStdoutLine?: (line: string) => void
}

export type RunResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  truncated: boolean
  durationMs: number
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000
const DEFAULT_MAX_OUTPUT = 1024 * 1024

/**
 * Runs a program to completion. Rejects only when it cannot start (not found, refused argument,
 * spawn error); a non-zero exit, a timeout or an abort resolve with the details.
 */
export async function runProcess(spec: RunSpec): Promise<RunResult> {
  const env = spec.env ?? process.env
  const launch = await resolveCommand(spec.program, spec.args ?? [], env)
  const started = Date.now()
  const stdout = new TailBuffer(spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT)
  const stderr = new TailBuffer(spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT)

  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(launch.file, launch.args, {
      cwd: spec.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      // Its own process group, so a timeout can end the program and everything it started.
      detached: process.platform !== 'win32'
    })
    let timedOut = false
    let aborted = false
    let ending: Promise<void> | null = null
    const end = (): void => {
      if (!ending && child.pid !== undefined) {
        ending = killTree(child.pid)
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      end()
    }, spec.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const onAbort = (): void => {
      aborted = true
      end()
    }
    if (spec.signal?.aborted) {
      onAbort()
    } else {
      spec.signal?.addEventListener('abort', onAbort, { once: true })
    }
    const finish = (): void => {
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
    }

    const lines = spec.onStdoutLine ? new LineSplitter(spec.onStdoutLine) : null
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk)
      lines?.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    // A program that exits without reading its input makes the write fail; that is not an error.
    child.stdin.on('error', () => undefined)
    child.stdin.end(spec.input ?? '')

    child.once('error', (error) => {
      finish()
      reject(error)
    })
    child.once('close', (code, signal) => {
      finish()
      lines?.end()
      resolve({
        code,
        signal,
        stdout: stdout.text(),
        stderr: stderr.text(),
        timedOut,
        aborted,
        truncated: stdout.truncated || stderr.truncated,
        durationMs: Date.now() - started
      })
    })
  })
}
