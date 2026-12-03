import type { Mission, Task, Verdict } from '@director/core'
import { scriptedMissionVerdict, scriptedTaskVerdict } from '@director/providers'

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

/**
 * The verifier for a mission, or null when none can judge it yet: its candidates then wait
 * rather than being accepted unchecked.
 */
export function verifierFor(mission: Mission): Verifier | null {
  return mission.provider === 'scripted' ? scripted : null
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
