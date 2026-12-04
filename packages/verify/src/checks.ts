import type { Check, CheckResult } from '@director/core'
import { runProcess } from '@director/proc'
import { redactText } from './redact.js'

/** Characters of each check's output kept as evidence, from the end. */
const TAIL = 2_000

export type CheckRun = Omit<CheckResult, 'counted'>

/**
 * Runs checks one after another in `cwd`. A check that cannot start (program not found, refused
 * argument) is a failed check, not an error, so one bad entry cannot stop verification.
 */
export async function runChecks(
  checks: readonly Check[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<CheckRun[]> {
  const runs: CheckRun[] = []
  for (const check of checks) {
    const started = Date.now()
    try {
      // oxlint-disable-next-line no-await-in-loop -- checks share the machine; one at a time
      const result = await runProcess({
        program: check.program,
        args: check.args,
        cwd,
        env: { ...env, CI: '1' },
        timeoutMs: check.timeoutMinutes * 60_000,
        maxOutputBytes: 64 * 1024
      })
      runs.push({
        name: check.name,
        passed: result.code === 0 && !result.timedOut,
        exitCode: result.code,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        outputTail: tail(`${result.stdout}\n${result.stderr}`)
      })
    } catch (error) {
      runs.push({
        name: check.name,
        passed: false,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        outputTail: tail(error instanceof Error ? error.message : String(error))
      })
    }
  }
  return runs
}

const tail = (text: string): string => {
  const trimmed = text.trim()
  return redactText(trimmed.length > TAIL ? `…${trimmed.slice(-TAIL)}` : trimmed)
}
