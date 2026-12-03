import type { DispatchRequest, Handoff } from '@director/core'

/** Where a run works: a private checkout of the repository at the request's starting point. */
export type Workspace = { path: string; start: string }

/**
 * Gives each run its own checkout and turns what the worker left there into a candidate. The
 * service supplies the git-backed one; tests use a plain folder.
 */
export interface Workspaces {
  prepare(request: DispatchRequest): Promise<Workspace>
  /** Records the worker's changes and returns the handoff with what git says changed. */
  finish(request: DispatchRequest, workspace: Workspace, handoff: Handoff): Promise<Handoff>
  /** Removes the checkout. Called once a run has ended, however it ended. */
  release(request: DispatchRequest, workspace: Workspace): Promise<void>
}
