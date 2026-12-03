import type { Handoff } from './contract.js'

/** What a provider is asked to do. The operation ID names this one send, forever. */
export type DispatchRequest = {
  operationId: string
  missionId: string
  taskKey: string
  attempt: number
  provider: string
  providerOptions: Record<string, unknown>
  repoRoot: string
  startCommit: string | null
  /**
   * What the worker starts from: the candidate commits of the task's dependencies, merged in
   * order. Empty means the mission's start commit. Requests stored before this existed lack it.
   */
  baseCommits: string[]
  goal: string
  title: string
  spec: string
  writeScope: string[]
  contextPack: { id: string; text: string } | null
}

/** What a provider says when it takes a request. */
export type DispatchReceipt = { providerRef: string } & Record<string, unknown>

type EventBase = {
  operationId: string
  /** Unique per operation; a repeated ID is the same event delivered twice. */
  eventId: string
}

export type ProviderEvent = EventBase &
  (
    | { kind: 'started' }
    | { kind: 'progress'; message: string }
    | { kind: 'usage'; inputTokens: number; outputTokens: number; costUsd: number | null }
    | { kind: 'completed'; handoff: Handoff }
    | { kind: 'failed'; reason: string }
  )

/** A provider's answer to "what happened to this operation?" */
export type QueryResult =
  | { status: 'not_found' }
  | { status: 'accepted' | 'running' | 'completed' | 'failed' }
  | { status: 'unknown'; reason: string }

export type ClaimResult =
  | { kind: 'claimed'; request: DispatchRequest }
  | {
      kind: 'idle' | 'waiting' | 'budget' | 'paused' | 'finished'
      reason: string
    }

export type SendTicket = { send: true; request: DispatchRequest } | { send: false; reason: string }

export type ReconcileAction = 'resend' | 'wait' | 'none'
