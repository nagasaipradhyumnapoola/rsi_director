/** What one line of an agent's JSON output meant to Director. */
export type Parsed =
  | { kind: 'progress'; message: string }
  | { kind: 'usage'; inputTokens: number; outputTokens: number; costUsd: number | null }

/** How a run ended, once the agent's process has exited. */
export type Outcome = { ok: true; summary: string } | { ok: false; reason: string }

/** Reads one run's output. Each run gets a fresh parser, so it may keep state. */
export interface AgentParser {
  line(value: Record<string, unknown>): Parsed[]
  end(exitCode: number | null, stderr: string): Outcome
}

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** A line of progress short enough for an event. */
export const brief = (value: string, limit = 200): string => {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/** The last lines of stderr, for a failure that left no structured reason. */
export const exitReason = (agent: string, code: number | null, stderr: string): string => {
  const tail = stderr.trim().split('\n').slice(-3).join(' ').trim()
  return `${agent} exited with ${code ?? 'a signal'}${tail ? `: ${brief(tail, 400)}` : ''}`
}

/** A summary kept as written, cut at a length the event log can hold. */
export const clip = (value: string, limit = 4_000): string =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value
