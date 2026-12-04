import { join } from 'node:path'
import type { DirectorEngine, Evaluator, Mission, Task, Verdict } from '@director/core'
import {
  addWorktree,
  candidateRef,
  commitCandidate,
  MergeConflictError,
  removeWorktree,
  type Git,
  type Worktree
} from '@director/git'
import { scriptedMissionVerdict, scriptedTaskVerdict } from '@director/providers'
import { evaluateCommit, measureBaseline, type EvaluationTarget } from '@director/verify'

/** Decides whether a candidate is accepted. Workers never reach what it checks. */
export type Verifier = {
  verifyTask(mission: Mission, task: Task, attempt: number): Promise<Verdict>
  verifyMission(mission: Mission): Promise<Verdict>
}

const scripted: Verifier = {
  verifyTask: async (mission, task, attempt) =>
    scriptedTaskVerdict(mission.providerOptions, task.key, attempt),
  verifyMission: async (mission) => scriptedMissionVerdict(mission.providerOptions)
}

/** A verdict for a check that could not run at all, which never counts as a pass. */
export function brokenVerdict(reason: string): Verdict {
  return {
    passed: false,
    newFailures: [`verification could not run: ${reason}`],
    baselineFailures: [],
    checksRun: [],
    evaluator: 'none',
    candidateVersion: null
  }
}

export type VerifierDeps = { engine: DirectorEngine; git: Git; profileDir: string }

/**
 * The verifier for a mission, or null when none can judge it yet: its candidates then wait
 * rather than being accepted unchecked. Real agents are judged by the project's evaluator, which
 * only a person can set.
 */
export function verifierFactory(deps: VerifierDeps): (mission: Mission) => Verifier | null {
  return (mission) => {
    if (mission.provider === 'scripted') {
      return scripted
    }
    const evaluator = deps.engine.getEvaluator(mission.projectId)
    return evaluator ? new ProtectedVerifier(deps, evaluator) : null
  }
}

class ProtectedVerifier implements Verifier {
  private readonly name: string

  constructor(
    private readonly deps: VerifierDeps,
    private readonly evaluator: Evaluator
  ) {
    this.name = `protected-v${evaluator.version}`
  }

  async verifyTask(mission: Mission, task: Task, attempt: number): Promise<Verdict> {
    const commit = task.handoff?.candidateVersion
    if (!commit) {
      return brokenVerdict(`task ${task.key} left no candidate commit`)
    }
    const baseline = await this.baseline(mission)
    return evaluateCommit(
      this.target(mission, `${task.key}-${attempt}`),
      commit,
      mission.startCommit,
      baseline,
      this.name
    )
  }

  /** Merges the candidates no other task built on, and verifies that as the mission's result. */
  async verifyMission(mission: Mission): Promise<Verdict> {
    const tasks = this.deps.engine.listTasks(mission.id)
    const usedBy = new Set(tasks.flatMap((task) => task.dependsOn))
    const leaves = tasks
      .filter((task) => !usedBy.has(task.key))
      .map((task) => task.handoff?.candidateVersion)
    if (leaves.some((commit) => !commit)) {
      return brokenVerdict('a finished task left no candidate commit')
    }
    const { repoRoot } = this.deps.engine.findProject(mission.projectId)
    const mergeDir = join(this.deps.profileDir, 'verify', mission.id, 'final-merge')
    let tree: Worktree
    try {
      tree = await addWorktree(this.deps.git, {
        repo: repoRoot,
        path: mergeDir,
        bases: leaves as string[]
      })
    } catch (error) {
      if (error instanceof MergeConflictError) {
        return brokenVerdict(error.message)
      }
      throw error
    }
    let final: string
    try {
      const ref = candidateRef(mission.id, 'final', 1)
      const message = `Director: mission ${mission.id}\n`
      final = (await commitCandidate(this.deps.git, tree, ref, message)).commit
    } finally {
      await removeWorktree(this.deps.git, repoRoot, tree.path)
    }
    const baseline = await this.baseline(mission)
    const target = this.target(mission, 'final')
    return evaluateCommit(target, final, mission.startCommit, baseline, this.name)
  }

  /** Each check's result at the start commit, measured once per mission. */
  private async baseline(mission: Mission): Promise<Record<string, boolean>> {
    const known = this.deps.engine.getBaseline(mission.id)
    const missing = this.evaluator.checks.filter((check) => known?.[check.name] === undefined)
    if (missing.length === 0 && known) {
      return known
    }
    const measured = await measureBaseline(
      { ...this.target(mission, 'baseline'), config: { ...this.evaluator, checks: missing } },
      mission.startCommit
    )
    this.deps.engine.recordBaseline(mission.id, measured)
    return { ...known, ...measured }
  }

  private target(mission: Mission, label: string): EvaluationTarget {
    return {
      git: this.deps.git,
      repo: this.deps.engine.findProject(mission.projectId).repoRoot,
      workdir: join(this.deps.profileDir, 'verify', mission.id, label),
      config: this.evaluator
    }
  }
}
