import type { DispatchRequest, ProviderEvent } from '@director/core'
import { describe, expect, it } from 'vitest'
import { parseScript, scriptedTaskVerdict, stepFor } from './script.js'
import { ScriptedProvider } from './scripted.js'

function request(providerOptions: Record<string, unknown>, attempt = 1): DispatchRequest {
  return {
    operationId: `op-${attempt}`,
    missionId: 'msn_1',
    taskKey: 'a',
    attempt,
    provider: 'scripted',
    providerOptions,
    repoRoot: '/repo',
    startCommit: null,
    baseCommits: [],
    goal: 'goal',
    title: 'A',
    spec: 'do a',
    writeScope: ['src/a'],
    contextPack: null
  }
}

describe('scripted provider', () => {
  it('plays a run to completion and reports usage', async () => {
    const provider = new ScriptedProvider()
    const events: ProviderEvent[] = []
    const ended = new Promise<void>((resolve) => {
      void provider.send(request({ delayMs: 1 }), (event) => {
        events.push(event)
        if (event.kind === 'completed' || event.kind === 'failed') {
          resolve()
        }
      })
    })
    await ended
    expect(events.map((event) => event.kind)).toEqual(['started', 'usage', 'completed'])
    expect(await provider.query('op-1')).toEqual({ status: 'completed' })
    expect(await provider.query('op-unknown')).toEqual({ status: 'not_found' })
    await provider.close()
  })

  it('stops a hanging run on cancel and says how it ended', async () => {
    const provider = new ScriptedProvider()
    const events: ProviderEvent[] = []
    await provider.send(request({ delayMs: 1, tasks: { a: [{ outcome: 'hang' }] } }), (event) =>
      events.push(event)
    )
    await provider.cancel('op-1')
    expect(events.at(-1)).toMatchObject({ kind: 'failed', reason: 'cancelled' })
    expect(await provider.query('op-1')).toEqual({ status: 'failed' })
  })

  it('plays each attempt from its own step, repeating the last', () => {
    const script = parseScript({ tasks: { a: [{ outcome: 'fail' }, { verdict: 'fail' }] } })
    expect(stepFor(script, 'a', 1).outcome).toBe('fail')
    expect(stepFor(script, 'a', 3).verdict).toBe('fail')
    expect(stepFor(script, 'other', 1).outcome).toBe('complete')
    expect(scriptedTaskVerdict({ tasks: { a: [{ verdict: 'fail' }] } }, 'a', 1).passed).toBe(false)
  })

  it('refuses a script it cannot play', () => {
    expect(() => parseScript({ tasks: { a: [{ outcome: 'explode' }] } })).toThrow(/outcome/)
    expect(() => parseScript({ tasks: { a: [] } })).toThrow(/1 to 20 steps/)
    expect(() => parseScript({ delayMs: -1 })).toThrow(/delayMs/)
    expect(() => parseScript({ tasks: { a: [{ costUsd: Number.NaN }] } })).toThrow(/costUsd/)
  })
})
