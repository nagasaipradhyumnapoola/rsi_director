import { describe, expect, it } from 'vitest'
import { setup } from './test-support.js'

const by = 'person:desktop'

describe('project memory', () => {
  it('keeps proposals out of the active list until a person accepts them', () => {
    const { engine } = setup()
    const project = engine.findProject('fixture')
    const proposed = engine.proposeMemory(
      project.id,
      'pitfall',
      'The API tests need Redis',
      'msn_1'
    )
    expect(proposed).toMatchObject({ state: 'proposed', source: 'mission:msn_1' })
    expect(engine.proposeMemory(project.id, 'fact', 'The API tests need Redis', 'msn_2')).toBeNull()
    expect(engine.listMemory('fixture', ['active'])).toEqual([])
    const accepted = engine.acceptMemory(proposed?.id ?? '', by)
    expect(accepted).toMatchObject({ state: 'active', decidedBy: by })
    expect(() => engine.acceptMemory(accepted.id, by)).toThrow(/not waiting/)
  })

  it('adds, pins, forgets and compacts entries', () => {
    const { engine } = setup()
    const a = engine.addMemory('fixture', 'convention', 'Use pnpm', by)
    const b = engine.addMemory('fixture', 'convention', 'Run pnpm check before committing', by)
    expect(() => engine.addMemory('fixture', 'gossip', 'x', by)).toThrow(/kind/)
    expect(() => engine.addMemory('fixture', 'fact', '  ', by)).toThrow(/1 to 2000/)
    expect(engine.pinMemory(b.id, true, by).pinned).toBe(true)
    expect(engine.listMemory('fixture')[0]?.id).toBe(b.id)
    const merged = engine.compactMemory([a.id, b.id], 'Use pnpm; run pnpm check first', by)
    expect(merged).toMatchObject({ kind: 'convention', state: 'active' })
    expect(engine.getMemory(a.id)).toMatchObject({ state: 'forgotten', replacedBy: merged.id })
    expect(engine.getMemory(b.id).pinned).toBe(false)
    expect(() => engine.compactMemory([a.id, merged.id], 'x', by)).toThrow(/only active/)
    expect(engine.forgetMemory(merged.id, by).state).toBe('forgotten')
    expect(engine.listMemory('fixture')).toEqual([])
  })

  it('keeps at most 50 waiting proposals per project', () => {
    const { engine } = setup()
    const project = engine.findProject('fixture')
    for (let n = 0; n < 55; n += 1) {
      engine.proposeMemory(project.id, 'outcome', `note ${n}`, 'msn_1')
    }
    const waiting = engine.listMemory('fixture', ['proposed'])
    expect(waiting).toHaveLength(50)
    expect(waiting.some((entry) => entry.text === 'note 54')).toBe(true)
  })
})
