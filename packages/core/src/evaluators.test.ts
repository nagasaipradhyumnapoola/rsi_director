import { describe, expect, it } from 'vitest'
import { validateEvaluator } from './evaluators.js'
import { mission, setup, task } from './test-support.js'

const tests = { name: 'tests', program: 'npm', args: ['test'] }

describe('evaluators', () => {
  it('validates checks, protected paths and sensitive fields', () => {
    expect(
      validateEvaluator({ checks: [tests], protectedPaths: ['./tests/', 'package.json'] })
    ).toEqual({
      checks: [{ ...tests, timeoutMinutes: 10, required: false }],
      protectedPaths: ['tests', 'package.json'],
      sensitiveFields: []
    })
    expect(() => validateEvaluator({ checks: [] })).toThrow(/at least one check/)
    expect(() => validateEvaluator({ checks: [tests, tests] })).toThrow(/unique/)
    expect(() => validateEvaluator({ checks: [{ ...tests, program: './run.sh' }] })).toThrow(
      /bare name on PATH or an absolute path/
    )
    expect(() => validateEvaluator({ checks: [tests], protectedPaths: ['../outside'] })).toThrow(
      /stay inside it/
    )
    expect(() => validateEvaluator({ checks: [tests], protectedPaths: ['/etc'] })).toThrow(
      /relative to the repository/
    )
    expect(() => validateEvaluator({ checks: [{ ...tests, timeoutMinutes: 999 }] })).toThrow(
      /1 to 120/
    )
  })

  it('versions each change and keeps who made it', () => {
    const { engine } = setup()
    expect(engine.getEvaluator('fixture')).toBeNull()
    engine.setEvaluator('fixture', { checks: [tests] }, 'person:desktop')
    const second = engine.setEvaluator(
      'fixture',
      { checks: [{ ...tests, required: true }], sensitiveFields: ['customerId'] },
      'person:terminal'
    )
    expect(second).toMatchObject({ version: 2, updatedBy: 'person:terminal' })
    expect(engine.getEvaluator('fixture')?.checks[0]?.required).toBe(true)
  })

  it('remembers each check at the mission start', () => {
    const { engine } = setup()
    const created = mission(engine, [task('a')])
    expect(engine.getBaseline(created.id)).toBeNull()
    engine.recordBaseline(created.id, { tests: true, lint: false })
    expect(engine.getBaseline(created.id)).toEqual({ tests: true, lint: false })
  })
})
