import type { DirectorEngine } from '@director/core'
import { SETTLED_STATES, type PushFrame } from '@director/protocol'

export type Push = (frame: PushFrame) => void

type Sub = { id: number; owner: object; missionId: string; after: number; push: Push }

const PAGE = 500

/** Streams each followed mission's events, in order and once, until the mission settles. */
export class Followers {
  private nextId = 1
  private readonly subs = new Map<number, Sub>()

  constructor(private readonly engine: DirectorEngine) {}

  /** Starts a follow. Its first events go out after the caller's reply, never before it. */
  add(owner: object, missionId: string, after: number, push: Push): number {
    const sub: Sub = { id: this.nextId++, owner, missionId, after, push }
    this.subs.set(sub.id, sub)
    setImmediate(() => this.flush(sub))
    return sub.id
  }

  remove(owner: object, id: number): boolean {
    const sub = this.subs.get(id)
    if (!sub || sub.owner !== owner) {
      return false
    }
    return this.subs.delete(id)
  }

  removeOwner(owner: object): void {
    for (const sub of this.subs.values()) {
      if (sub.owner === owner) {
        this.subs.delete(sub.id)
      }
    }
  }

  changed(missionId: string): void {
    for (const sub of this.subs.values()) {
      if (sub.missionId === missionId) {
        this.flush(sub)
      }
    }
  }

  endAll(reason: string): void {
    for (const sub of this.subs.values()) {
      sub.push({ push: 'end', sub: sub.id, reason })
    }
    this.subs.clear()
  }

  private flush(sub: Sub): void {
    if (!this.subs.has(sub.id)) {
      return
    }
    for (;;) {
      const events = this.engine.events(sub.missionId, sub.after, PAGE)
      for (const event of events) {
        sub.push({ push: 'event', sub: sub.id, event })
        sub.after = event.seq
      }
      if (events.length < PAGE) {
        break
      }
    }
    const { state } = this.engine.getMission(sub.missionId)
    if ((SETTLED_STATES as readonly string[]).includes(state)) {
      this.subs.delete(sub.id)
      sub.push({ push: 'end', sub: sub.id, reason: `the mission is ${state}` })
    }
  }
}
