import { subjectHash, type Approval } from '@director/core'
import { METHODS, type DirectorClient, type Following, type Method } from '@director/protocol'

/** What the window may ask for. Following is done through `follow`, never by raw method. */
const ALLOWED = new Set<string>(
  METHODS.filter((method) => !['hello', 'mission.follow', 'mission.unfollow'].includes(method))
)

export type Shown<T> = T & { shownHash: string }

/** An approval as the window shows it, with the hash a decision on exactly this must carry. */
export const shown = (approval: Approval): Shown<Approval> => ({
  ...approval,
  shownHash: subjectHash(approval.action, approval.subject)
})

/** Adds the shown hash wherever approvals come back, so the window never hashes them itself. */
function withHashes(method: string, result: unknown): unknown {
  if (method === 'approval.list' && Array.isArray(result)) {
    return result.map((item) => shown(item as Approval))
  }
  if (method === 'approval.get') {
    return shown(result as Approval)
  }
  if (method === 'mission.status' && result && typeof result === 'object') {
    const detail = result as { approvals: Approval[] }
    return { ...detail, approvals: detail.approvals.map(shown) }
  }
  return result
}

export type Inbound =
  | { id: number; method: string; params?: Record<string, unknown> }
  | { id: number; follow: string; after?: number }
  | { id: number; unfollow: number }

export type Outbound =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }
  | { push: 'event'; sub: number; event: unknown }
  | { push: 'ended'; sub: number; reason: string }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Carries the window's requests to the service over the person connection, and pushes mission
 * events back. The window never sees the person secret: only this process holds it.
 */
export class Bridge {
  private readonly follows = new Map<number, Following>()

  constructor(
    private readonly client: DirectorClient,
    private readonly send: (message: Outbound) => void
  ) {}

  async handle(line: string): Promise<void> {
    let message: Inbound
    try {
      message = JSON.parse(line) as Inbound
    } catch {
      return
    }
    if (!message || typeof message !== 'object' || typeof message.id !== 'number') {
      return
    }
    const { id } = message
    try {
      this.send({ id, ok: true, result: await this.answer(message) })
    } catch (error) {
      this.send({ id, ok: false, error: errorText(error) })
    }
  }

  private async answer(message: Inbound): Promise<unknown> {
    if ('follow' in message) {
      // Events that were already waiting arrive before `follow` returns, and the window learns
      // the subscription from the reply, so pushes are held until just after the reply is sent.
      let sub: number | null = null
      const held: Array<(sub: number) => void> = []
      const push = (deliver: (sub: number) => void) =>
        sub === null ? held.push(deliver) : deliver(sub)
      const following = await this.client.follow(
        String(message.follow),
        Number(message.after ?? 0),
        (event) => push((id) => this.send({ push: 'event', sub: id, event })),
        (reason) =>
          push((id) => {
            this.follows.delete(id)
            this.send({ push: 'ended', sub: id, reason })
          })
      )
      this.follows.set(following.sub, following)
      setImmediate(() => {
        sub = following.sub
        for (const deliver of held.splice(0)) {
          deliver(following.sub)
        }
      })
      return { sub: following.sub, missionId: following.missionId }
    }
    if ('unfollow' in message) {
      await this.follows.get(Number(message.unfollow))?.stop()
      this.follows.delete(Number(message.unfollow))
      return { sub: message.unfollow }
    }
    if (!ALLOWED.has(message.method)) {
      throw new Error(`The window cannot call ${message.method}.`)
    }
    const method = message.method as Exclude<Method, 'hello'>
    const result = await this.client.call(method, (message.params ?? {}) as never)
    return withHashes(method, result)
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.follows.values()].map((item) => item.stop()))
    this.follows.clear()
    this.client.close()
  }
}
