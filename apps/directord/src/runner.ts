import type { DirectorEngine, Mission, ProviderEvent, QueryResult } from '@director/core'
import type { Provider } from '@director/providers'
import { brokenVerdict, type Verifier } from './verifier.js'

export type RunnerDeps = {
  engine: DirectorEngine
  providers: ReadonlyMap<string, Provider>
  verifierFor: (mission: Mission) => Verifier | null
  /** The memory each of a mission's tasks starts with, keyed by task. */
  packsFor?: (missionId: string) => Record<string, { id: string; text: string }>
  /** Called once a mission's verdict is recorded, whichever way it went. */
  settled?: (missionId: string) => void
  /** Called after anything about a mission changed, so followers see it. */
  changed: (missionId: string) => void
  log: (line: string) => void
  /** How often sends whose outcome is unclear are checked with their provider. */
  sweepMs?: number
  /** How long a provider may take to take a request before its outcome counts as unknown. */
  sendTimeoutMs?: number
}

const ACTIVE = new Set(['queued', 'running', 'blocked', 'verifying'])

/**
 * Drives missions: claims tasks, sends them, records what providers report, and verifies
 * candidates. Each mission is driven by one loop at a time; a change while it runs queues
 * another pass instead of a second loop.
 */
export class MissionRunner {
  private readonly busy = new Set<string>()
  private readonly again = new Set<string>()
  /** Sends this process is making now. A sweep never asks about these, so never resends them. */
  private readonly inFlight = new Set<string>()
  private readonly idleWaiters: Array<() => void> = []
  private sweepTimer: NodeJS.Timeout | null = null
  /** Two sweeps at once could both resend the same request. */
  private sweeping = false
  private closed = false

  constructor(private readonly deps: RunnerDeps) {}

  /** Settles what a previous run left open, then drives every mission that still has work. */
  async start(): Promise<void> {
    await this.sweep()
    for (const mission of this.deps.engine.listMissions(10_000)) {
      if (ACTIVE.has(mission.state)) {
        this.kick(mission.id)
      }
    }
    this.sweepTimer = setInterval(() => {
      this.sweep().catch((error: unknown) => this.deps.log(`sweep failed: ${String(error)}`))
    }, this.deps.sweepMs ?? 15_000)
    this.sweepTimer.unref()
  }

  kick(missionId: string): void {
    if (this.closed) {
      return
    }
    if (this.busy.has(missionId)) {
      this.again.add(missionId)
      return
    }
    this.busy.add(missionId)
    this.pump(missionId)
      .catch((error: unknown) => this.deps.log(`mission ${missionId}: ${errorText(error)}`))
      .finally(() => {
        this.busy.delete(missionId)
        if (this.again.delete(missionId)) {
          this.kick(missionId)
        } else if (this.busy.size === 0) {
          for (const resolve of this.idleWaiters.splice(0)) {
            resolve()
          }
        }
      })
  }

  /** Cancels a mission and stops the runs it already sent. */
  async cancel(missionId: string, reason: string | null): Promise<Mission> {
    const result = this.deps.engine.cancel(missionId, reason)
    this.deps.changed(missionId)
    await Promise.all(
      result.inFlight.map(async (operationId) => {
        const attempt = this.deps.engine
          .missionDetail(missionId)
          .attempts.find((item) => item.operationId === operationId)
        const provider = attempt && this.deps.providers.get(attempt.provider)
        await provider?.cancel(operationId).catch((error: unknown) => {
          this.deps.log(`cancel ${operationId}: ${errorText(error)}`)
        })
      })
    )
    return this.deps.engine.getMission(missionId)
  }

  /** Resolves once no mission is being driven. For tests and orderly shutdown. */
  whenIdle(): Promise<void> {
    return this.busy.size === 0
      ? Promise.resolve()
      : new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
    }
    await this.whenIdle()
  }

  private async pump(missionId: string): Promise<void> {
    const { engine } = this.deps
    for (;;) {
      for (const attempt of engine.unsentDispatches(missionId)) {
        // oxlint-disable-next-line no-await-in-loop -- one send at a time keeps claims in order
        await this.send(missionId, attempt.operationId, false)
      }
      let claim = engine.claimNext(missionId, this.deps.packsFor?.(missionId))
      while (claim.kind === 'claimed' && !this.closed) {
        this.deps.changed(missionId)
        // oxlint-disable-next-line no-await-in-loop -- one send at a time keeps claims in order
        await this.send(missionId, claim.request.operationId, false)
        claim = engine.claimNext(missionId, this.deps.packsFor?.(missionId))
      }
      this.deps.changed(missionId)
      // oxlint-disable-next-line no-await-in-loop -- verdicts can make more tasks ready; claim again
      if (this.closed || !(await this.verify(missionId))) {
        return
      }
    }
  }

  private async send(missionId: string, operationId: string, verifiedNotFound: boolean) {
    const { engine } = this.deps
    const ticket = engine.beginSend(operationId, verifiedNotFound)
    if (!ticket.send) {
      return
    }
    this.deps.changed(missionId)
    const provider = this.deps.providers.get(ticket.request.provider)
    if (!provider) {
      const reason = `provider ${ticket.request.provider} is not available in this Director`
      this.ingest(missionId, { operationId, eventId: 'unavailable', kind: 'failed', reason })
      return
    }
    this.inFlight.add(operationId)
    try {
      const receipt = await withTimeout(
        provider.send(ticket.request, (event) => this.ingest(missionId, event)),
        this.deps.sendTimeoutMs ?? 30_000
      )
      engine.recordReceipt(operationId, receipt)
    } catch (error) {
      // The reply is lost, so whether the provider has the request is unknown: ask, never assume.
      this.deps.log(`send ${operationId}: ${errorText(error)}`)
      engine.reconcile(operationId, await query(provider, operationId))
    } finally {
      this.inFlight.delete(operationId)
      this.deps.changed(missionId)
    }
  }

  private ingest(missionId: string, event: ProviderEvent): void {
    try {
      if (this.deps.engine.ingestEvent(event)) {
        this.deps.changed(missionId)
        this.kick(missionId)
      }
    } catch (error) {
      this.deps.log(`event ${event.operationId}/${event.eventId}: ${errorText(error)}`)
    }
  }

  /** Verifies candidates, then the mission. Returns true if it recorded any verdict. */
  private async verify(missionId: string): Promise<boolean> {
    const { engine } = this.deps
    const mission = engine.getMission(missionId)
    const verifier = this.deps.verifierFor(mission)
    if (!verifier) {
      return false
    }
    let recorded = false
    // A task already verifying here was left so by a stop mid-check: this loop is the only one.
    const tasks = engine
      .listTasks(missionId)
      .filter((task) => task.state === 'candidate' || task.state === 'verifying')
    for (const task of tasks) {
      const current = task.state === 'candidate' ? engine.beginTaskVerification(task.id) : task
      this.deps.changed(missionId)
      const attempt = engine
        .missionDetail(missionId)
        .attempts.filter((item) => item.taskId === task.id).length
      // oxlint-disable-next-line no-await-in-loop -- one check at a time; checks share the machine
      const verdict = await verifier
        .verifyTask(mission, current, attempt)
        .catch((error: unknown) => brokenVerdict(errorText(error)))
      engine.recordTaskVerdict(task.id, verdict)
      recorded = true
    }
    if (engine.getMission(missionId).state === 'verifying') {
      const verdict = await verifier
        .verifyMission(engine.getMission(missionId))
        .catch((error: unknown) => brokenVerdict(errorText(error)))
      engine.recordMissionVerdict(missionId, verdict)
      recorded = true
      try {
        this.deps.settled?.(missionId)
      } catch (error) {
        this.deps.log(`after mission ${missionId}: ${errorText(error)}`)
      }
    }
    if (recorded) {
      this.deps.changed(missionId)
    }
    return recorded
  }

  /** Asks providers about every send whose outcome this process does not already know. */
  private async sweep(): Promise<void> {
    if (this.sweeping || this.closed) {
      return
    }
    this.sweeping = true
    try {
      await this.sweepOnce()
    } finally {
      this.sweeping = false
    }
  }

  private async sweepOnce(): Promise<void> {
    const { engine } = this.deps
    const open = engine
      .dispatchesToReconcile()
      .filter((attempt) => !this.inFlight.has(attempt.operationId))
    await Promise.all(
      open.map(async (attempt) => {
        const provider = this.deps.providers.get(attempt.provider)
        if (!provider) {
          return
        }
        const action = engine.reconcile(
          attempt.operationId,
          await query(provider, attempt.operationId)
        )
        this.deps.changed(attempt.missionId)
        if (action === 'resend' && !this.inFlight.has(attempt.operationId)) {
          await this.send(attempt.missionId, attempt.operationId, true)
        } else {
          this.kick(attempt.missionId)
        }
      })
    )
  }
}

/** A send that never answers is treated like a lost reply: the provider is asked later. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000} seconds`)), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

async function query(provider: Provider, operationId: string): Promise<QueryResult> {
  try {
    return await provider.query(operationId)
  } catch (error) {
    return { status: 'unknown', reason: errorText(error) }
  }
}

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
