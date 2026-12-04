import type { DirectorClient } from '@director/protocol'

export type Values = Record<string, string | boolean | undefined>

export type CommandIo = {
  out: (text: string) => void
  err: (text: string) => void
  cwd: string
  json: boolean
  /** A keyboard, for attach; absent when input is not a terminal. */
  keys?: NodeJS.ReadStream
  /** Asks for the desktop's terminal approval code without echoing it. */
  readCode: () => Promise<string>
  /** Asks for another secret, such as an API key, without echoing it. */
  readSecret: (prompt: string) => Promise<string>
}

export type Command = (
  client: DirectorClient,
  args: string[],
  values: Values,
  io: CommandIo
) => Promise<number>

export class UsageError extends Error {}

export function need(args: string[], index: number, what: string): string {
  const value = args[index]
  if (!value) {
    throw new UsageError(`Give ${what}.`)
  }
  return value
}

export function print(io: CommandIo, value: unknown, human: () => string): void {
  io.out(io.json ? JSON.stringify(value, null, 2) : human())
}

export function numberFlag(values: Values, name: string): number | undefined {
  const raw = values[name]
  if (raw === undefined || typeof raw === 'boolean') {
    return undefined
  }
  const value = Number(raw)
  if (!Number.isFinite(value)) {
    throw new UsageError(`--${name} takes a number, not ${raw}.`)
  }
  return value
}

const BUDGET_FLAGS = {
  'max-usd': 'maxUsd',
  'max-turns': 'maxTurns',
  'max-minutes': 'maxMinutes',
  workers: 'maxParallelWorkers',
  retries: 'maxRetriesPerTask'
} as const

/** Budget limits given as flags, keyed the way the service names them. */
export function budgetFlags(values: Values): Record<string, number> {
  const patch: Record<string, number> = {}
  for (const [flag, key] of Object.entries(BUDGET_FLAGS)) {
    const value = numberFlag(values, flag)
    if (value !== undefined) {
      patch[key] = value
    }
  }
  return patch
}

/**
 * The desktop's terminal approval code, for person-only actions from the terminal. `--code` only
 * says to ask for it: the code itself is typed or piped in, never passed as an argument.
 */
export async function codeOf(values: Values, io: CommandIo): Promise<{ code?: string }> {
  if (values.code !== true) {
    return {}
  }
  const code = (await io.readCode()).trim()
  if (!code) {
    throw new UsageError('No code was entered.')
  }
  return { code }
}
