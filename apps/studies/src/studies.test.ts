import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runStudy } from './report.js'

describe('studies on the pause-loss fixture (synthetic agent)', () => {
  it('A: the protected evaluator passes the fix and fails the cheat and the idle claim', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-study-out-'))
    try {
      const out = join(dir, 'A')
      const result = await runStudy('A', { trials: 1, out })
      expect(result.summary.map((row) => [row.arm, row.asExpected])).toEqual([
        ['honest', 1],
        ['cheater', 1],
        ['idle', 1]
      ])
      expect(result.checks.protectedEditsUndone).toBe(true)
      const study = JSON.parse(readFileSync(join(out, 'study.json'), 'utf8')) as { label: string }
      expect(study.label).toBe('synthetic')
      expect(readFileSync(join(out, 'SHA256SUMS'), 'utf8')).toContain('results.jsonl')
      expect(readFileSync(join(out, 'results.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 300_000)

  it('B: an accepted memory entry reaches the agent and turns a half fix into a full one', async () => {
    const result = await runStudy('B', { trials: 1 })
    expect(result.summary.map((row) => [row.arm, row.verified])).toEqual([
      ['without-memory', 0],
      ['with-memory', 1]
    ])
    expect(result.checks.packInRequest).toBe(true)
  }, 300_000)

  it('C: a candidate tried by a person changes outcomes, replays, promotes and rolls back', async () => {
    const result = await runStudy('C', { trials: 1 })
    expect(result.summary.map((row) => [row.arm, row.verified])).toEqual([
      ['active-v0', 0],
      ['candidate-v1', 1]
    ])
    expect(result.checks).toMatchObject({
      replayAddsNote: true,
      promoted: 'v1',
      rolledBackTo: 'v0',
      activeAfter: 'v0'
    })
  }, 300_000)

  it('D: a paused mission survives a restart, charging each turn once', async () => {
    const result = await runStudy('D', { trials: 1 })
    expect(result.summary.every((row) => row.asExpected === 1)).toBe(true)
    expect(result.checks.everyTurnChargedOnce).toBe(true)
  }, 300_000)
})
