import { SETTLED_STATES } from '@director/protocol'
import type { DirectorEngine } from '@director/core'
import {
  defaultRouteDeps,
  keyAccount,
  osCredentialStore,
  reviewMission,
  type CredentialStore,
  type ReasonerOutcome,
  type RouteDeps
} from '@director/rsi'

export type ReasonerOptions = {
  engine: DirectorEngine
  /** Where API keys live. Default: the operating system's credential store. */
  credentials?: CredentialStore
  /** Replaces how routes reach the network or run CLIs; tests use it. */
  routeDeps?: Partial<RouteDeps>
  log?: (line: string) => void
}

/** The API routes, each with the credential its key is stored under. */
export const KEY_ROUTES = ['anthropic', 'openai', 'openai-compatible'] as const

/**
 * Runs the reasoner after missions settle, one review at a time, off the mission path: a failing
 * or slow reasoner never holds a mission up. It only stores proposals.
 */
export class Reasoner {
  readonly credentials: CredentialStore
  private readonly deps: RouteDeps
  private readonly abort = new AbortController()
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private readonly options: ReasonerOptions) {
    this.credentials = options.credentials ?? osCredentialStore()
    this.deps = {
      ...defaultRouteDeps((account) => this.credentials.get(account)),
      ...options.routeDeps,
      signal: this.abort.signal
    }
  }

  /** Called when a mission settles; does nothing unless a person turned the reasoner on. */
  settled(missionId: string): void {
    if (this.closed || !this.options.engine.improvement.reasonerConfig().enabled) {
      return
    }
    void this.review(missionId).then(
      (outcome) => this.report(missionId, outcome),
      (error: unknown) => this.options.log?.(`reasoner failed on ${missionId}: ${String(error)}`)
    )
  }

  /** Reviews a settled mission, after any review already running. */
  review(missionId: string): Promise<ReasonerOutcome> {
    const mission = this.options.engine.getMission(missionId)
    if (!(SETTLED_STATES as readonly string[]).includes(mission.state)) {
      return Promise.resolve({ skipped: 'the mission has not settled' })
    }
    const next = this.queue.then(() =>
      this.closed
        ? { skipped: 'the service is stopping' }
        : reviewMission(this.options.engine, missionId, this.deps)
    )
    this.queue = next.catch(() => undefined)
    return next
  }

  async keys(): Promise<Record<string, boolean>> {
    const found: Record<string, boolean> = {}
    for (const kind of KEY_ROUTES) {
      const account = keyAccount({ kind, model: 'x' }) as string
      // oxlint-disable-next-line no-await-in-loop -- one store tool at a time; there are three
      found[kind] = await this.credentials.get(account).then(
        (key) => key !== null,
        () => false
      )
    }
    return found
  }

  async close(): Promise<void> {
    this.closed = true
    this.abort.abort()
    await this.queue
  }

  private report(missionId: string, outcome: ReasonerOutcome): void {
    if ('skipped' in outcome) {
      this.options.log?.(`reasoner skipped ${missionId}: ${outcome.skipped}`)
    } else if (outcome.run.error) {
      this.options.log?.(`reasoner run ${outcome.run.id} failed: ${outcome.run.error}`)
    } else {
      this.options.log?.(
        `reasoner run ${outcome.run.id} proposed ${outcome.proposals.length} change(s) for a person to review`
      )
    }
  }
}
