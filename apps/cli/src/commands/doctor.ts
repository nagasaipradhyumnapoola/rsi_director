import { runProcess } from '@director/proc'
import { ensureProfile, profileLocation } from '@director/profile'

export type CheckStatus = 'ok' | 'warn' | 'fail'

export type Check = {
  name: string
  status: CheckStatus
  detail: string
}

export type DoctorReport = {
  ok: boolean
  checks: Check[]
}

/** What doctor looks at, injectable so tests can stand in for the machine. */
export type DoctorDeps = {
  nodeVersion: string
  hasSqlite: () => Promise<boolean>
  /** The first line `program --version` prints, or null when it is missing or fails. */
  version: (program: string) => Promise<string | null>
  profile: () => Promise<{ dir: string; error: string | null }>
}

const MIN_NODE = [22, 13, 0]
/** `rev-parse --path-format` and the worktree commands Director relies on. */
const MIN_GIT = [2, 31, 0]

export const AGENT_CLIS = [
  { name: 'claude', label: 'Claude Code' },
  { name: 'codex', label: 'Codex' },
  { name: 'opencode', label: 'OpenCode' }
] as const

export async function doctor(deps: DoctorDeps): Promise<DoctorReport> {
  const checks: Check[] = []

  const node = parseVersion(deps.nodeVersion)
  checks.push(
    node && atLeast(node, MIN_NODE)
      ? { name: 'node', status: 'ok', detail: deps.nodeVersion }
      : {
          name: 'node',
          status: 'fail',
          detail: `${deps.nodeVersion}; Director needs 22.13 or later`
        }
  )

  checks.push(
    (await deps.hasSqlite())
      ? { name: 'sqlite', status: 'ok', detail: 'built into Node' }
      : { name: 'sqlite', status: 'fail', detail: 'node:sqlite is unavailable; update Node' }
  )

  // Every probe can take seconds (a cold agent CLI start); run them side by side.
  const [gitLine, profile, ...agentLines] = await Promise.all([
    deps.version('git'),
    deps.profile(),
    ...AGENT_CLIS.map((agent) => deps.version(agent.name))
  ])
  const git = gitLine ? parseVersion(gitLine) : null
  checks.push(
    !gitLine
      ? { name: 'git', status: 'fail', detail: 'not found on PATH; install git 2.31 or later' }
      : git && atLeast(git, MIN_GIT)
        ? { name: 'git', status: 'ok', detail: git.join('.') }
        : { name: 'git', status: 'fail', detail: `${gitLine}; Director needs 2.31 or later` }
  )

  checks.push(
    profile.error
      ? { name: 'profile', status: 'fail', detail: `${profile.dir}: ${profile.error}` }
      : { name: 'profile', status: 'ok', detail: profile.dir }
  )

  for (const [index, agent] of AGENT_CLIS.entries()) {
    const line = agentLines[index]
    checks.push(
      line
        ? { name: agent.name, status: 'ok', detail: line }
        : {
            name: agent.name,
            status: 'warn',
            detail: `${agent.label} CLI not found on PATH; install it and sign in with its own login to use it`
          }
    )
  }

  return { ok: checks.every((check) => check.status !== 'fail'), checks }
}

function parseVersion(text: string): number[] | null {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null
}

function atLeast(version: number[], minimum: number[]): boolean {
  for (let index = 0; index < minimum.length; index++) {
    const have = version[index] ?? 0
    const need = minimum[index] ?? 0
    if (have !== need) {
      return have > need
    }
  }
  return true
}

export function formatDoctor(report: DoctorReport): string {
  const width = Math.max(...report.checks.map((check) => check.name.length))
  const lines = report.checks.map(
    (check) => `  ${check.status.padEnd(5)} ${check.name.padEnd(width)}  ${check.detail}`
  )
  const agents = report.checks.filter((check) =>
    AGENT_CLIS.some((agent) => agent.name === check.name && check.status === 'ok')
  )
  const footer = report.ok
    ? 'All required checks passed.'
    : 'Fix the failed checks above, then run director doctor again.'
  const note =
    agents.length > 0
      ? '\nAgent CLIs use their own sign-in. Confirm your plan allows automated use before running missions on one.'
      : ''
  return `${lines.join('\n')}\n${footer}${note}`
}

/** The real machine. */
export function machineDeps(env: NodeJS.ProcessEnv = process.env): DoctorDeps {
  return {
    nodeVersion: process.version,
    hasSqlite: async () => {
      try {
        await import('node:sqlite')
        return true
      } catch {
        return false
      }
    },
    version: async (program) => {
      try {
        const result = await runProcess({ program, args: ['--version'], env, timeoutMs: 15_000 })
        const line = result.stdout.trim().split(/\r?\n/)[0]?.trim()
        return result.code === 0 && line ? line.slice(0, 120) : null
      } catch {
        return null
      }
    },
    profile: async () => {
      let dir = '(unknown)'
      try {
        dir = profileLocation(env).dir
        await ensureProfile(dir)
        return { dir, error: null }
      } catch (error) {
        return { dir, error: error instanceof Error ? error.message : String(error) }
      }
    }
  }
}
