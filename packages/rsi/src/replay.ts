import type { DirectorEngine, Policy } from '@director/core'
import { buildPack } from '@director/memory'

export type ReplayTask = { key: string; title: string; before: string; after: string }

export type Replay = {
  missionId: string
  from: string
  to: string
  budgetBefore: Policy['budget']
  budgetAfter: Policy['budget']
  tasks: ReplayTask[]
}

/**
 * A dry run of a past mission under another policy: what each task would have started with, and
 * the limits it would have had. Nothing is sent and nothing changes.
 */
export function replayMission(engine: DirectorEngine, missionId: string, policyId: string): Replay {
  const mission = engine.getMission(missionId)
  const ledger = engine.improvement
  const target = ledger.getPolicy(policyId)
  let current: Policy
  try {
    current = ledger.getPolicy(mission.policyVersion).policy
  } catch {
    current = ledger.getPolicy('v0').policy
  }
  const entries = engine.listMemory(mission.projectId, ['active'])
  const render = (policy: Policy, task: Parameters<typeof buildPack>[1]) =>
    policy.packChars === 0
      ? ''
      : (buildPack(entries, task, policy.packChars, policy.notes)?.text ?? '')
  return {
    missionId,
    from: mission.policyVersion,
    to: target.id,
    budgetBefore: current.budget,
    budgetAfter: target.policy.budget,
    tasks: engine.listTasks(missionId).map((task) => ({
      key: task.key,
      title: task.title,
      before: render(current, task),
      after: render(target.policy, task)
    }))
  }
}
