import type { DirectorClient } from '@director/protocol'

export type Values = Record<string, string | boolean | undefined>

export type CommandIo = {
  out: (text: string) => void
  err: (text: string) => void
  cwd: string
  json: boolean
  /** A keyboard, for attach; absent when input is not a terminal. */
  keys?: NodeJS.ReadStream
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

/** The desktop's terminal approval code, for person-only actions from the terminal. */
export function codeOf(values: Values): { code?: string } {
  return typeof values.code === 'string' ? { code: values.code } : {}
}
