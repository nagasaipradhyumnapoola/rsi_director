import { describe, expect, it } from 'vitest'
import { eventLine, stateClass, subjectLines, usd, when } from './format.js'

const event = (type: string, payload: Record<string, unknown>) => ({
  missionId: 'msn_1',
  seq: 1,
  type,
  source: 'director',
  payload,
  at: '2026-12-04T10:00:00.000Z'
})

describe('window formatting', () => {
  it('describes events in one line', () => {
    expect(eventLine(event('task.state', { task: 'api', from: 'running', to: 'candidate' }))).toBe(
      'task api running -> candidate'
    )
    expect(
      eventLine(
        event('verify.task_failed', {
          task: 'api',
          evaluator: 'protected-v2',
          newFailures: ['lint']
        })
      )
    ).toBe('failed api (protected-v2): lint')
    expect(eventLine(event('dispatch.accepted', { task: 'api' }))).toBe('dispatch.accepted api')
  })

  it('formats money, states, times and approval subjects', () => {
    expect(usd(0.0123)).toBe('$0.0123')
    expect(usd(12)).toBe('$12.00')
    expect(stateClass('verified')).toBe('good')
    expect(stateClass('<b>')).toBe('')
    expect(when('not a date')).toBe('not a date')
    expect(subjectLines({ target: 'main', commit: 'abc' })).toEqual([
      ['commit', 'abc'],
      ['target', 'main']
    ])
  })
})
