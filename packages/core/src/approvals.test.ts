import { describe, expect, it } from 'vitest'
import { subjectHash } from './approvals.js'
import { DirectorDb } from './db.js'
import { mission, setup, task } from './test-support.js'

const subject = { repo: 'fixture', commit: 'c0ffee1', target: 'origin/main' }

describe('approvals', () => {
  it('binds a grant to exactly what was shown, and lets it be used once', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const request = engine.requestApproval(m.id, 'push', subject)
    expect(engine.requestApproval(m.id, 'push', { ...subject }).id).toBe(request.id)

    const other = subjectHash('push', { ...subject, commit: 'deadbee' })
    expect(() => engine.decideApproval(request.id, 'grant', other, 'person')).toThrow(
      /not what was shown/
    )
    engine.decideApproval(request.id, 'grant', request.subjectHash, 'person')

    // A different commit is not covered by this grant.
    expect(() => engine.consumeApproval(m.id, 'push', { ...subject, commit: 'deadbee' })).toThrow(
      /No granted approval/
    )
    expect(engine.consumeApproval(m.id, 'push', subject).state).toBe('consumed')
    expect(() => engine.consumeApproval(m.id, 'push', subject)).toThrow(/No granted approval/)
  })

  it('hashes subjects independently of key order', () => {
    expect(subjectHash('push', { a: '1', b: '2' })).toBe(subjectHash('push', { b: '2', a: '1' }))
    expect(subjectHash('push', subject)).not.toBe(subjectHash('pull_request', subject))
  })

  it('expires undecided and unused approvals', () => {
    const { engine, clock } = setup()
    const m = mission(engine, [task('a')])
    const pending = engine.requestApproval(m.id, 'push', subject, 60_000)
    clock.advance(61_000)
    expect(() => engine.decideApproval(pending.id, 'grant', pending.subjectHash, 'person')).toThrow(
      /expired/
    )
    expect(engine.getApproval(pending.id).state).toBe('expired')

    const granted = engine.requestApproval(m.id, 'push', subject, 60_000)
    engine.decideApproval(granted.id, 'grant', granted.subjectHash, 'person')
    clock.advance(61_000)
    expect(() => engine.consumeApproval(m.id, 'push', subject)).toThrow(/No granted approval/)
  })

  it('records a decline, which can then be neither changed nor used', () => {
    const { engine } = setup()
    const m = mission(engine, [task('a')])
    const request = engine.requestApproval(m.id, 'external_write', { url: 'https://example.test' })
    engine.decideApproval(request.id, 'decline', request.subjectHash, 'person')
    expect(() => engine.decideApproval(request.id, 'grant', request.subjectHash, 'person')).toThrow(
      /already declined/
    )
    expect(() =>
      engine.consumeApproval(m.id, 'external_write', { url: 'https://example.test' })
    ).toThrow()
  })
})

describe('database', () => {
  it('rolls back a failed transaction, nested ones included', () => {
    const { db, engine } = setup()
    const m = mission(engine, [task('a')])
    const before = engine.getMission(m.id).revision
    expect(() =>
      db.tx(() => {
        engine.pause(m.id)
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(engine.getMission(m.id)).toMatchObject({ state: 'queued', revision: before })
  })

  it('refuses a database from a newer Director', () => {
    const db = new DirectorDb(':memory:')
    db.run("UPDATE meta SET value = '99' WHERE key = 'schema'")
    expect(() => (db as unknown as { migrate(): void }).migrate()).toThrow(/Update Director/)
    db.close()
  })
})
