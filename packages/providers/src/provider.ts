import type { DispatchReceipt, DispatchRequest, ProviderEvent, QueryResult } from '@director/core'

export type EmitEvent = (event: ProviderEvent) => void

/**
 * A coding agent Director can send work to. Each request carries an operation ID the provider
 * keeps, so Director can ask later what became of it instead of sending it again.
 */
export interface Provider {
  readonly name: string
  /** Hands over a request and returns once the provider holds it. Events follow through `emit`. */
  send(request: DispatchRequest, emit: EmitEvent): Promise<DispatchReceipt>
  /** What happened to an operation; used after a lost reply or a restart. */
  query(operationId: string): Promise<QueryResult>
  /** Stops a run. The provider still reports, through `emit`, how it ended. */
  cancel(operationId: string): Promise<void>
  /** Stops every run and lets go of what the provider holds. */
  close(): Promise<void>
}
