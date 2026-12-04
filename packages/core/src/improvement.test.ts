import { describe, expect, it } from 'vitest'
import { DEFAULT_REASONER } from './reasoner.js'
import { mission, setup, task } from './test-support.js'

const by = 'person:desktop'
const config = { ...DEFAULT_REASONER, enabled: true, dailyUsd: 0.1, perRunUsd: 0.04 }

describe('policy versions', () => {
  it('starts with v0 active and makes candidates that only narrow', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    expect(ledger.activePolicy()).toMatchObject({ id: 'v0', state: 'active', parent: null })
    const candidate = ledger.createCandidate('v0', { notes: ['Run the tests first'] }, 'try', by)
    expect(candidate).toMatchObject({ id: 'v1', state: 'candidate', parent: 'v0' })
    expect(ledger.activePolicy().id).toBe('v0')
    expect(() => ledger.createCandidate('v0', { budget: { maxUsd: 500 } }, 'wider', by)).toThrow(
      /only narrow maxUsd/
    )
    expect(() => ledger.createCandidate('v0', { packChars: 9_000 }, 'big', by)).toThrow(/packChars/)
  })

  it('promotes and rolls back by promoting a retired version', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    ledger.createCandidate('v0', { packChars: 2_000 }, 'smaller packs', by)
    expect(ledger.promote('v1', by)).toMatchObject({ state: 'active', promotedBy: by })
    expect(ledger.getPolicy('v0').state).toBe('retired')
    expect(ledger.promote('v0', by).state).toBe('active')
    expect(ledger.getPolicy('v1').state).toBe('retired')
    expect(ledger.listPolicies().filter((item) => item.state === 'active')).toHaveLength(1)
  })
})

describe('reasoner ledger', () => {
  it('never runs the same digest twice and stops at the daily limit', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    const m = mission(engine, [task('a')])
    const first = ledger.beginRun(m.id, 'hash-1', config)
    expect('run' in first).toBe(true)
    expect(ledger.beginRun(m.id, 'hash-1', config)).toEqual({
      skipped: 'the reasoner has already seen this digest'
    })
    if ('run' in first) {
      ledger.finishRun(first.run.id, { inputTokens: 10, outputTokens: 5, usd: 0.07 })
    }
    expect(ledger.spentToday()).toBeCloseTo(0.07)
    const second = ledger.beginRun(m.id, 'hash-2', config)
    expect(second).toMatchObject({ skipped: expect.stringMatching(/limit is reached/) })
  })

  it('keeps the reserve when a failed run reports no cost', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    const m = mission(engine, [task('a')])
    const begun = ledger.beginRun(m.id, 'h', config)
    if (!('run' in begun)) {
      throw new Error('expected a run')
    }
    const run = ledger.finishRun(begun.run.id, {
      inputTokens: 0,
      outputTokens: 0,
      usd: null,
      error: 'down'
    })
    expect(run).toMatchObject({ state: 'failed', usd: 0.04, error: 'down' })
  })

  it('validates settings: https only, known routes, sane limits', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    const route = { kind: 'openai-compatible', model: 'llama3', baseUrl: 'http://example.com/v1' }
    expect(() => ledger.configureReasoner({ route }, by)).toThrow(/https/)
    expect(
      ledger.configureReasoner({ route: { ...route, baseUrl: 'http://localhost:11434/v1/' } }, by)
        .route.baseUrl
    ).toBe('http://localhost:11434/v1')
    expect(() => ledger.configureReasoner({ route: { kind: 'shell', model: 'x' } }, by)).toThrow(
      /one of/
    )
    expect(() =>
      ledger.configureReasoner({ enabled: true, dailyUsd: 0.01, perRunUsd: 0.5 }, by)
    ).toThrow(/perRunUsd/)
    expect(ledger.reasonerConfig().route.kind).toBe('openai-compatible')
  })
})

describe('proposals', () => {
  it('refuse widening patches and become candidates only when a person accepts', () => {
    const { engine } = setup()
    const ledger = engine.improvement
    const m = mission(engine, [task('a')])
    const begun = ledger.beginRun(m.id, 'h', config)
    if (!('run' in begun)) {
      throw new Error('expected a run')
    }
    const runId = begun.run.id
    expect(() =>
      ledger.addProposal(runId, m.id, {
        summary: 's',
        rationale: 'r',
        patch: { budget: { maxTurns: 99 } }
      })
    ).toThrow(/only narrow/)
    expect(() =>
      ledger.addProposal(runId, m.id, { summary: 's', rationale: 'r', patch: { evaluator: {} } })
    ).toThrow(/may change only/)
    const proposal = ledger.addProposal(runId, m.id, {
      summary: 'Ask for tests',
      rationale: 'Two tasks shipped without tests',
      patch: { notes: ['Add a test with every change'] }
    })
    expect(ledger.listPolicies()).toHaveLength(1)
    const accepted = ledger.acceptProposal(proposal.id, by)
    expect(accepted).toMatchObject({ state: 'accepted', policyVersion: 'v1', decidedBy: by })
    expect(ledger.getPolicy('v1')).toMatchObject({
      state: 'candidate',
      policy: { notes: ['Add a test with every change'] }
    })
    expect(ledger.activePolicy().id).toBe('v0')
    expect(() => ledger.dismissProposal(proposal.id, by)).toThrow(/already accepted/)
  })

  it('reports how missions went under each version', () => {
    const { engine } = setup()
    mission(engine, [task('a')], { policyVersion: 'v0' })
    mission(engine, [task('a')], { policyVersion: 'v1' })
    expect(engine.improvement.stats().map((row) => [row.policyVersion, row.missions])).toEqual([
      ['v0', 1],
      ['v1', 1]
    ])
  })
})
