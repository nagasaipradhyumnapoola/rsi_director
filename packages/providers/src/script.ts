import { DirectorError, type Verdict } from '@director/core'

/** What one scripted attempt does. */
export type ScriptStep = {
  outcome: 'complete' | 'fail' | 'hang'
  costUsd: number | null
  inputTokens: number
  outputTokens: number
  /** What verification says about the candidate this attempt leaves. */
  verdict: 'pass' | 'fail'
  summary: string | null
}

/**
 * A scripted mission, given as the mission's provider options. Each task lists its attempts in
 * order; later attempts repeat the last step. Tasks not listed complete, cost a cent and pass.
 */
export type Script = {
  delayMs: number
  tasks: Record<string, ScriptStep[]>
  missionVerdict: 'pass' | 'fail'
}

export const DEFAULT_STEP: ScriptStep = {
  outcome: 'complete',
  costUsd: 0.01,
  inputTokens: 1_200,
  outputTokens: 300,
  verdict: 'pass',
  summary: null
}

const bad = (message: string) =>
  new DirectorError('invalid_argument', `Scripted provider: ${message}`)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function choice<T extends string>(
  value: unknown,
  choices: readonly T[],
  name: string,
  fallback: T
): T {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) {
    throw bad(`${name} must be one of ${choices.join(', ')}.`)
  }
  return value as T
}

function amount(value: unknown, name: string, max: number, fallback: number): number {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw bad(`${name} must be a number from 0 to ${max}.`)
  }
  return value
}

function parseStep(value: unknown, where: string): ScriptStep {
  if (!isRecord(value)) {
    throw bad(`${where} must be an object.`)
  }
  const summary = value.summary
  if (summary !== undefined && (typeof summary !== 'string' || summary.length > 2_000)) {
    throw bad(`${where}.summary must be text of at most 2000 characters.`)
  }
  return {
    outcome: choice(value.outcome, ['complete', 'fail', 'hang'], `${where}.outcome`, 'complete'),
    costUsd:
      value.costUsd === null
        ? null
        : amount(value.costUsd, `${where}.costUsd`, 1_000, DEFAULT_STEP.costUsd ?? 0),
    inputTokens: Math.trunc(
      amount(value.inputTokens, `${where}.inputTokens`, 1e9, DEFAULT_STEP.inputTokens)
    ),
    outputTokens: Math.trunc(
      amount(value.outputTokens, `${where}.outputTokens`, 1e9, DEFAULT_STEP.outputTokens)
    ),
    verdict: choice(value.verdict, ['pass', 'fail'], `${where}.verdict`, 'pass'),
    summary: summary ?? null
  }
}

/** Reads a scripted mission's options, refusing anything it would not know how to play. */
export function parseScript(options: Record<string, unknown>): Script {
  const tasks: Record<string, ScriptStep[]> = {}
  const listed = options.tasks ?? {}
  if (!isRecord(listed)) {
    throw bad('tasks must map task keys to lists of steps.')
  }
  for (const [key, steps] of Object.entries(listed)) {
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 20) {
      throw bad(`tasks.${key} must list 1 to 20 steps.`)
    }
    tasks[key] = steps.map((step, index) => parseStep(step, `tasks.${key}[${index}]`))
  }
  return {
    delayMs: Math.trunc(amount(options.delayMs, 'delayMs', 60_000, 20)),
    tasks,
    missionVerdict: choice(options.missionVerdict, ['pass', 'fail'], 'missionVerdict', 'pass')
  }
}

/** The step a task's numbered attempt plays. */
export function stepFor(script: Script, taskKey: string, attempt: number): ScriptStep {
  const steps = script.tasks[taskKey]
  if (!steps) {
    return DEFAULT_STEP
  }
  return steps[Math.min(attempt, steps.length) - 1] ?? DEFAULT_STEP
}

const verdict = (passed: boolean, what: string): Verdict => ({
  passed,
  newFailures: passed ? [] : [`scripted check failed for ${what}`],
  baselineFailures: [],
  checksRun: ['scripted'],
  evaluator: 'scripted',
  candidateVersion: null
})

/** The verdict a scripted run gives a task's candidate from its numbered attempt. */
export function scriptedTaskVerdict(
  options: Record<string, unknown>,
  taskKey: string,
  attempt: number
): Verdict {
  return verdict(stepFor(parseScript(options), taskKey, attempt).verdict === 'pass', taskKey)
}

export function scriptedMissionVerdict(options: Record<string, unknown>): Verdict {
  return verdict(parseScript(options).missionVerdict === 'pass', 'the mission')
}
