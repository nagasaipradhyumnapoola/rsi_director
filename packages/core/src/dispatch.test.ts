import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claimAndSend, complete, fail, mission, pass, setup, task } from './test-support.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function verifyTask(
  engine: ReturnType<typeof setup>['engine'],
  missionId: string,
  key: string,
  verdict = pass
) {
  const current = engine.listTasks(missionId).find((item) => item.key === key)
  if (!current) {
    throw new Error(`no task ${key}`)
  }
  engine.beginTaskVerification(current.id)
  return engine.recordTaskVerdict(current.id, verdict)
}

describe('dispatch protocol', () => {
  it('runs dependent tasks in order to a verified mission, charging what was reported', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a'), task('b', ['a'])])
    const first = claimAndSend(engine, m.id)
    expect(first.taskKey).toBe('a')
    // b waits for a to pass.
    expect(engine.claimNext(m.id).kind).toBe('waiting')
    complete(engine, first.operationId)
    verifyTask(engine, m.id, 'a')
    const second = claimAndSend(engine, m.id)
    expect(second.taskKey).toBe('b')
    complete(engine, second.operationId)
    verifyTask(engine, m.id, 'b')
    expect(engine.getMission(m.id).state).toBe('verifying')
    engine.recordMissionVerdict(m.id, pass)
    const detail = engine.missionDetail(m.id)
    expect(detail.mission.state).toBe('verified')
    expect(detail.budget).toMatchObject({
      turnsUsed: 2,
      turnsReserved: 0,
      usdSpent: 0.2,
      usdReported: 0.2,
      unreportedAttempts: 0
    })
    expect(detail.attempts.map((attempt) => attempt.inputTokens)).toEqual([100, 100])
  })

  it('records a repeated provider event once', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const sent = claimAndSend(engine, m.id)
    const usage = {
      operationId: sent.operationId,
      eventId: 'u1',
      kind: 'usage' as const,
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.2
    }
    expect(engine.ingestEvent(usage)).toBe(true)
    expect(engine.ingestEvent(usage)).toBe(false)
    expect(engine.missionDetail(m.id).attempts[0]?.reportedUsd).toBe(0.2)
    expect(engine.countEvents(m.id, 'provider.usage')).toBe(1)
  })

  it('ignores a cost or token count that is not a sane number, so spend cannot go down', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const sent = claimAndSend(engine, m.id)
    const base = { operationId: sent.operationId, kind: 'usage' as const }
    engine.ingestEvent({
      ...base,
      eventId: 'u1',
      inputTokens: Number.NaN,
      outputTokens: -5,
      costUsd: -10
    })
    engine.ingestEvent({
      ...base,
      eventId: 'u2',
      inputTokens: 1,
      outputTokens: 1,
      costUsd: Number.NaN
    })
    engine.ingestEvent({ operationId: sent.operationId, eventId: 'f', kind: 'failed', reason: 'x' })
    const detail = engine.missionDetail(m.id)
    expect(detail.attempts[0]).toMatchObject({ inputTokens: 1, outputTokens: 1, reportedUsd: null })
    // Nothing valid was reported, so the run is charged the estimate.
    expect(detail.budget.usdSpent).toBe(0.25)
  })

  it('never sends twice, and resends only after the provider proves it never got the request', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const claim = engine.claimNext(m.id)
    if (claim.kind !== 'claimed') {
      throw new Error('expected a claim')
    }
    const op = claim.request.operationId
    expect(engine.beginSend(op).send).toBe(true)
    // The reply was lost. A second plain send is refused.
    expect(engine.beginSend(op)).toEqual({ send: false, reason: 'the attempt is sending' })
    expect(engine.reconcile(op, { status: 'not_found' })).toBe('resend')
    expect(engine.beginSend(op, true).send).toBe(true)
    expect(engine.missionDetail(m.id).attempts[0]?.sendCount).toBe(2)
  })

  it('keeps the reservation, and the worker slot, while the provider cannot say', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a'), task('b')], { budget: { maxParallelWorkers: 1 } })
    const claim = engine.claimNext(m.id)
    if (claim.kind !== 'claimed') {
      throw new Error('expected a claim')
    }
    engine.beginSend(claim.request.operationId)
    expect(
      engine.reconcile(claim.request.operationId, { status: 'unknown', reason: 'offline' })
    ).toBe('wait')
    expect(engine.missionDetail(m.id).budget.turnsReserved).toBe(1)
    expect(engine.claimNext(m.id).kind).toBe('waiting')
    // Without proof it never arrived, an unknown dispatch is not resent.
    expect(engine.beginSend(claim.request.operationId).send).toBe(false)
  })

  it('survives a restart between claim and send without losing or doubling work', () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-core-'))
    dirs.push(dir)
    const path = join(dir, 'director.db')
    const first = setup(path)
    const m = mission(first.engine, [task('a')])
    const claim = first.engine.claimNext(m.id)
    first.db.close()

    const second = setup(path)
    const unsent = second.engine.unsentDispatches(m.id)
    expect(unsent.map((attempt) => attempt.operationId)).toEqual([
      claim.kind === 'claimed' ? claim.request.operationId : ''
    ])
    expect(second.engine.claimNext(m.id).kind).toBe('waiting')
    second.db.close()
  })

  it('retries a failed attempt, then fails the mission and blocks dependents', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a'), task('b', ['a'])], { budget: { maxRetriesPerTask: 1 } })
    for (const n of [1, 2]) {
      const sent = claimAndSend(engine, m.id)
      expect(sent.attempt).toBe(n)
      engine.ingestEvent({
        operationId: sent.operationId,
        eventId: 'f',
        kind: 'failed',
        reason: 'crashed'
      })
    }
    const detail = engine.missionDetail(m.id)
    expect(detail.tasks.map((t) => t.state)).toEqual(['failed', 'blocked'])
    expect(detail.mission.state).toBe('failed')
    // Neither run reported a cost, so each is charged the estimate.
    expect(detail.budget.unreportedAttempts).toBe(2)
    expect(detail.budget.usdSpent).toBe(0.5)
  })

  it('sends a task back after a failed verdict while retries last', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    complete(engine, claimAndSend(engine, m.id).operationId)
    expect(verifyTask(engine, m.id, 'a', fail).state).toBe('pending')
    expect(claimAndSend(engine, m.id).attempt).toBe(2)
  })

  it('never runs tasks with overlapping write scopes at once', () => {
    const { engine } = setup()
    const m = mission(engine, [
      task('a', [], ['src']),
      task('b', [], ['src/b']),
      task('c', [], ['docs'])
    ])
    expect(claimAndSend(engine, m.id).taskKey).toBe('a')
    expect(claimAndSend(engine, m.id).taskKey).toBe('c')
  })
})
