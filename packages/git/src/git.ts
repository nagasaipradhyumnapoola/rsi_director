import { mkdirSync } from 'node:fs'
import { runProcess, type RunResult } from '@director/proc'

export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly result: RunResult
  ) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')
    const how = result.timedOut ? 'timed out' : `exited with ${result.code ?? result.signal}`
    super(`git ${args[0] ?? ''} ${how}${detail ? `: ${detail}` : ''}`)
    this.name = 'GitError'
  }
}

export type GitOptions = {
  /** An empty folder Director owns; hooks are looked up here, so none ever run. */
  noHooksDir: string
  env?: NodeJS.ProcessEnv
}

export type GitCall = {
  input?: string
  timeoutMs?: number
  /** Resolve with the result on a non-zero exit instead of throwing. */
  allowFailure?: boolean
}

/** Who Director's own commits are by. Never the user, so its commits are easy to tell apart. */
const IDENTITY = { name: 'Director', email: 'director@localhost.invalid' }

/**
 * Runs git so that nothing in a repository can make it run a program: hooks are pointed at an
 * empty folder, fsmonitor is off, system config is skipped, prompts are off, and git's own
 * variables from the caller's environment are dropped so they cannot redirect it. Config keys
 * that name a program are refused separately, by `assertSafeConfig`.
 */
export class Git {
  private readonly env: NodeJS.ProcessEnv

  constructor(private readonly options: GitOptions) {
    mkdirSync(options.noHooksDir, { recursive: true })
    const base = options.env ?? process.env
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(base)) {
      if (!/^GIT_/i.test(key)) {
        env[key] = value
      }
    }
    this.env = {
      ...env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
      GIT_AUTHOR_NAME: IDENTITY.name,
      GIT_AUTHOR_EMAIL: IDENTITY.email,
      GIT_COMMITTER_NAME: IDENTITY.name,
      GIT_COMMITTER_EMAIL: IDENTITY.email
    }
  }

  async run(cwd: string, args: readonly string[], call: GitCall = {}): Promise<RunResult> {
    const full = [
      '-c',
      `core.hooksPath=${this.options.noHooksDir}`,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.quotePath=false',
      ...args
    ]
    const result = await runProcess({
      program: 'git',
      args: full,
      cwd,
      env: this.env,
      timeoutMs: call.timeoutMs ?? 120_000,
      ...(call.input === undefined ? {} : { input: call.input })
    })
    if (result.code !== 0 && !call.allowFailure) {
      throw new GitError(args, result)
    }
    return result
  }

  /** Trimmed stdout of a call that must succeed. */
  async text(cwd: string, args: readonly string[], call: GitCall = {}): Promise<string> {
    return (await this.run(cwd, args, call)).stdout.trim()
  }
}
