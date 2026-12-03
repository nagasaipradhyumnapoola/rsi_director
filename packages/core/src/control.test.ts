import { describe, expect, it } from 'vitest'
import { DirectorError } from './errors.js'
import { claimAndSend, complete, mission, setup, task } from './test-support.js'

describe('budgets', () => {
  it('blocks a mission at its spend limit until a person raises it', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a'), task('b')], {
      budget: { maxUsd: 0.3, estimatedUsdPerTurn: 0.25, maxParallelWorkers: 1 }
    })
    complete(engine, claimAndSend(engine, m.id).operationId, 0.2)
    const claim = engine.claimNext(m.id)
    expect(claim.kind).toBe('budget')
    expect(engine.getMission(m.id).state).toBe('blocked')

    const raise = () => engine.updateBudget(m.id, { maxUsd: 1 }, false)
    expect(raise).toThrow(DirectorError)
    expect(raise).toThrow(/Only a person can raise a budget/)
    expect(engine.getMission(m.id).budget.maxUsd).toBe(0.3)

    expect(engine.updateBudget(m.id, { maxUsd: 1 }, true).state).toBe('running')
    expect(engine.claimNext(m.id).kind).toBe('claimed')
  })

  it('lets anyone lower a limit, but treats a lower estimate as a raise', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    expect(engine.updateBudget(m.id, { maxTurns: 5 }, false).budget.maxTurns).toBe(5)
    expect(() => engine.updateBudget(m.id, { estimatedUsdPerTurn: 0.01 }, false)).toThrow(
      /Only a person/
    )
  })

  it('stops starting turns at the turn and time limits', () => {
    const { engine, clock } = setup()
    const turns = mission(engine, [task('a'), task('b')], { budget: { maxTurns: 1 } })
    complete(engine, claimAndSend(engine, turns.id).operationId)
    expect(engine.claimNext(turns.id)).toMatchObject({ kind: 'budget' })

    const timed = mission(engine, [task('a'), task('b')], { budget: { maxMinutes: 10 } })
    complete(engine, claimAndSend(engine, timed.id).operationId)
    clock.advance(11 * 60_000)
    expect(engine.claimNext(timed.id)).toMatchObject({ kind: 'budget', reason: /time limit/ })
  })

  it('rejects limits outside their range', () => {
    const { engine } = setup()
    expect(() => mission(engine, [task('a')], { budget: { maxTurns: 0 } })).toThrow(/maxTurns/)
    expect(() => mission(engine, [task('a')], { budget: { maxUsd: -1 } })).toThrow(/maxUsd/)
  })
})

describe('pause, resume and cancel', () => {
  it('holds a claimed attempt while paused and sends it after resume', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const claim = engine.claimNext(m.id)
    if (claim.kind !== 'claimed') {
      throw new Error('expected a claim')
    }
    engine.pause(m.id, 'lunch')
    expect(engine.claimNext(m.id).kind).toBe('paused')
    expect(engine.beginSend(claim.request.operationId)).toEqual({
      send: false,
      reason: 'the mission is paused'
    })
    expect(engine.resume(m.id).state).toBe('running')
    expect(engine.beginSend(claim.request.operationId).send).toBe(true)
  })

  it('releases unsent reservations and names the runs to stop', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a'), task('b')])
    const sent = claimAndSend(engine, m.id)
    engine.claimNext(m.id)
    const result = engine.cancel(m.id, 'changed my mind')
    expect(result.inFlight).toEqual([sent.operationId])
    const detail = engine.missionDetail(m.id)
    expect(detail.mission.state).toBe('cancelled')
    expect(detail.tasks.map((t) => t.state)).toEqual(['cancelled', 'cancelled'])
    expect(detail.budget.turnsReserved).toBe(1)
    // The run that was already sent ends and is charged; the unsent one never cost anything.
    engine.ingestEvent({
      operationId: sent.operationId,
      eventId: 'x',
      kind: 'failed',
      reason: 'cancelled'
    })
    expect(engine.missionDetail(m.id).budget).toMatchObject({ turnsReserved: 0, turnsUsed: 1 })
  })
})

describe('missions', () => {
  it('rejects bad task graphs', () => {
    const { engine } = setup()
    expect(() => mission(engine, [task('a'), task('a')])).toThrow(/share the key/)
    expect(() => mission(engine, [task('a', ['z'])])).toThrow(/depends on z/)
    expect(() => mission(engine, [task('a', ['b']), task('b', ['a'])])).toThrow(/loop: a -> b -> a/)
    expect(() => mission(engine, [])).toThrow(/1 to 100 tasks/)
  })

  it('keeps provider options with the mission and hands them to every dispatch', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')], { providerOptions: { model: 'small' } })
    expect(engine.getMission(m.id).providerOptions).toEqual({ model: 'small' })
    expect(claimAndSend(engine, m.id).providerOptions).toEqual({ model: 'small' })
    expect(() => mission(engine, [task('a')], { providerOptions: [] as never })).toThrow(/object/)
    const huge = { text: 'x'.repeat(70_000) }
    expect(() => mission(engine, [task('a')], { providerOptions: huge })).toThrow(/64 KiB/)
  })

  it('finds a mission by a unique prefix of its ID', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    expect(engine.resolveMission(m.id.slice(0, 8)).id).toBe(m.id)
    expect(() => engine.resolveMission('msn')).toThrow(/No mission msn/)
    expect(() => engine.resolveMission('nope-nope')).toThrow(/director list/)
  })

  it('registers a repository once and keeps names unique', () => {
    const { engine } = setup()
    const again = engine.registerProject(engine.findProject('fixture').repoRoot)
    expect(again.name).toBe('fixture')
    expect(() => engine.registerProject('relative/path')).toThrow(/absolute/)
  })
})
