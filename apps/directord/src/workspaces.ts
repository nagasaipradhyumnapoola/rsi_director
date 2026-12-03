import type { DispatchRequest, Handoff } from '@director/core'
import {
  addWorktree,
  candidateRef,
  commitCandidate,
  removeWorktree,
  worktreePath,
  type Git
} from '@director/git'
import type { Workspace, Workspaces } from '@director/providers'

const norm = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')

/** Paths outside a write scope; an empty scope allows the whole repository. */
export function outsideScope(paths: string[], scope: string[]): string[] {
  if (scope.length === 0) {
    return []
  }
  const allowed = scope.map(norm)
  return paths.filter(
    (path) => !allowed.some((entry) => path === entry || path.startsWith(`${entry}/`))
  )
}

/**
 * Each attempt works in its own detached worktree under the profile, starting from the mission's
 * start commit or its dependencies' candidates. What it leaves becomes a commit named
 * `refs/director/<mission>/<task>/<attempt>`; the user's branches never move.
 */
export class GitWorkspaces implements Workspaces {
  constructor(
    private readonly git: Git,
    private readonly profileDir: string
  ) {}

  async prepare(request: DispatchRequest): Promise<Workspace> {
    const fromDependencies = request.baseCommits ?? []
    const bases =
      fromDependencies.length > 0
        ? fromDependencies
        : request.startCommit
          ? [request.startCommit]
          : []
    return addWorktree(this.git, {
      repo: request.repoRoot,
      path: worktreePath(this.profileDir, request.missionId, request.taskKey, request.attempt),
      bases
    })
  }

  async finish(request: DispatchRequest, workspace: Workspace, handoff: Handoff): Promise<Handoff> {
    const candidate = await commitCandidate(
      this.git,
      workspace,
      candidateRef(request.missionId, request.taskKey, request.attempt),
      `Director: ${request.taskKey}, attempt ${request.attempt}\n\n${handoff.summary}\n`
    )
    const outside = outsideScope(candidate.changedPaths, request.writeScope)
    return {
      ...handoff,
      candidateVersion: candidate.commit,
      changedPaths: candidate.changedPaths,
      unresolved: [
        ...handoff.unresolved,
        ...outside.map((path) => `changed ${path}, outside the task's write scope`)
      ]
    }
  }

  async release(request: DispatchRequest, workspace: Workspace): Promise<void> {
    await removeWorktree(this.git, request.repoRoot, workspace.path)
  }
}
