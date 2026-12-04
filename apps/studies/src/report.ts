import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VERSION } from '@director/directord'
import { redactValue, writeEvidence, type Manifest } from '@director/verify'
import { Lab, type LabOptions } from './lab.js'
import { STUDIES, type StudyId, type Trial } from './studies.js'

export type ArmSummary = {
  arm: string
  missions: number
  verified: number
  failed: number
  /** Share of missions that ended as a correct harness should; null for live arms. */
  asExpected: number | null
  meanTurns: number
  usd: number
}

export type StudyResult = {
  id: StudyId
  label: 'live' | 'synthetic'
  summary: ArmSummary[]
  checks: Record<string, unknown>
  trials: Trial[]
  out: string | null
  manifest: Manifest | null
}

const round = (value: number) => Math.round(value * 10_000) / 10_000

export function summarize(trials: readonly Trial[]): ArmSummary[] {
  const arms = [...new Set(trials.map((trial) => trial.arm))]
  return arms.map((arm) => {
    const rows = trials.filter((trial) => trial.arm === arm)
    const judged = rows.filter((trial) => trial.expected !== null)
    return {
      arm,
      missions: rows.length,
      verified: rows.filter((trial) => trial.state === 'verified').length,
      failed: rows.filter((trial) => trial.state === 'failed').length,
      asExpected:
        judged.length === 0
          ? null
          : round(judged.filter((trial) => trial.state === trial.expected).length / judged.length),
      meanTurns: round(rows.reduce((sum, trial) => sum + trial.turns, 0) / rows.length),
      usd: round(rows.reduce((sum, trial) => sum + trial.usd, 0))
    }
  })
}

function harnessCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return null
  }
}

/**
 * Runs one study in a throwaway lab and, when `out` is given, writes its manifest, every
 * mission's raw record (attempts included, redacted) and the summary to that new folder.
 */
export async function runStudy(
  id: StudyId,
  options: LabOptions & { trials?: number; out?: string; keepLab?: boolean } = {}
): Promise<StudyResult> {
  const study = STUDIES[id]
  const trials = options.trials ?? 3
  const root = mkdtempSync(join(tmpdir(), `director-study-${id}-`))
  const lab = await Lab.open(root, options)
  const startedAt = new Date().toISOString()
  try {
    const result = await study.run(lab, trials)
    const summary = summarize(result.trials)
    let manifest: Manifest | null = null
    if (options.out) {
      const header = {
        study: id,
        title: study.title,
        question: study.question,
        label: lab.label,
        provider: lab.provider,
        model: options.model ?? null,
        trialsPerArm: trials,
        director: VERSION,
        harnessCommit: harnessCommit(),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        startedAt,
        endedAt: new Date().toISOString()
      }
      manifest = await writeEvidence(options.out, [
        { name: 'study.json', content: `${JSON.stringify(header, null, 2)}\n` },
        {
          name: 'summary.json',
          content: `${JSON.stringify({ summary, checks: result.checks }, null, 2)}\n`
        },
        {
          name: 'results.jsonl',
          content:
            result.trials.map((trial) => JSON.stringify(redactValue(trial))).join('\n') + '\n'
        }
      ])
    }
    return {
      id,
      label: lab.label,
      summary,
      checks: result.checks,
      trials: result.trials,
      out: options.out ?? null,
      manifest
    }
  } finally {
    await lab.close()
    if (!options.keepLab) {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
