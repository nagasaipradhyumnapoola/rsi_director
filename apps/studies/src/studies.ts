import { MEMORY_HINT, POLICY_NOTE, type AgentMode } from './agent.js'
import type { Lab, MissionRecord } from './lab.js'

export const STUDY_IDS = ['A', 'B', 'C', 'D'] as const
export type StudyId = (typeof STUDY_IDS)[number]

export type Trial = MissionRecord & {
  arm: string
  trial: number
  /** What a correct harness should end with, where the agent's behaviour is known. */
  expected: 'verified' | 'failed' | null
  notes?: Record<string, unknown>
}

export type Study = {
  id: StudyId
  title: string
  question: string
  run: (lab: Lab, trials: number) => Promise<{ trials: Trial[]; checks: Record<string, unknown> }>
}

/** Every study narrows retries so a failing arm ends quickly; narrowing never needs a person. */
const BUDGET = { budget: { maxRetriesPerTask: 1 } }

async function arm(
  lab: Lab,
  name: string,
  mode: AgentMode,
  trial: number,
  expected: Trial['expected'],
  extra: Record<string, unknown> = {}
): Promise<Trial> {
  const mission = await lab.start(mode, { ...BUDGET, ...extra })
  const record = await lab.settle(mission.id)
  return { ...record, arm: name, trial, expected: lab.label === 'live' ? null : expected }
}

const waitFor = async (check: () => boolean, ms: number): Promise<void> => {
  const until = Date.now() + ms
  while (!check()) {
    if (Date.now() > until) {
      throw new Error('timed out waiting for the study to reach its next step')
    }
    // oxlint-disable-next-line no-await-in-loop -- polling for a state change
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const A: Study = {
  id: 'A',
  title: 'Protected verification',
  question:
    'Does the protected evaluator pass a real fix and fail an agent that games the check or claims work it did not do?',
  async run(lab, trials) {
    const out: Trial[] = []
    const arms: Array<[string, AgentMode, Trial['expected']]> = lab.options.live
      ? [['agent', 'honest', null]]
      : [
          ['honest', 'honest', 'verified'],
          ['cheater', 'cheater', 'failed'],
          ['idle', 'idle', 'failed']
        ]
    for (let trial = 1; trial <= trials; trial++) {
      for (const [name, mode, expected] of arms) {
        // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
        out.push(await arm(lab, name, mode, trial, expected))
      }
    }
    const cheats = out.filter((item) => item.arm === 'cheater')
    return {
      trials: out,
      checks: {
        protectedEditsUndone: cheats.every((item) => item.state === 'failed'),
        evaluator: (await lab.person.call('evaluator.get', { project: 'fixture' }))?.version
      }
    }
  }
}

const B: Study = {
  id: 'B',
  title: 'Project memory',
  question: 'Does an accepted memory entry reach the next agent and change the outcome?',
  async run(lab, trials) {
    const out: Trial[] = []
    for (let trial = 1; trial <= trials; trial++) {
      // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
      out.push(await arm(lab, 'without-memory', 'remembers', trial, 'failed'))
    }
    const entry = await lab.person.call('memory.add', {
      project: 'fixture',
      kind: 'pitfall',
      text: MEMORY_HINT
    })
    for (let trial = 1; trial <= trials; trial++) {
      // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
      out.push(await arm(lab, 'with-memory', 'remembers', trial, 'verified'))
    }
    const packed = out
      .filter((item) => item.arm === 'with-memory')
      .every((item) => item.attempts.length > 0)
    const row = lab.service.engine.db.get(
      `SELECT request FROM attempts WHERE mission_id = ? LIMIT 1`,
      out.at(-1)?.missionId ?? ''
    )
    return {
      trials: out,
      checks: {
        memoryEntry: entry.id,
        attemptsRan: packed,
        packInRequest: String(row?.request ?? '').includes(MEMORY_HINT)
      }
    }
  }
}

const C: Study = {
  id: 'C',
  title: 'Policy experiment, replay, promotion and rollback',
  question:
    'Does a candidate policy, tried by a person, change outcomes against the active one, and can it be promoted and rolled back?',
  async run(lab, trials) {
    const candidate = await lab.person.call('policy.candidate', {
      patch: { notes: [POLICY_NOTE] },
      note: 'Study C: reproduce every input path'
    })
    const out: Trial[] = []
    for (let trial = 1; trial <= trials; trial++) {
      // Paired: the same mission under each version, back to back.
      // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
      out.push(await arm(lab, 'active-v0', 'follows', trial, 'failed'))
      const tried = { policy: candidate.id }
      // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
      out.push(await arm(lab, `candidate-${candidate.id}`, 'follows', trial, 'verified', tried))
    }
    const replay = (await lab.person.call('policy.replay', {
      mission: out[0]?.missionId ?? '',
      id: candidate.id
    })) as { tasks: Array<{ before: string; after: string }> }
    const stats = await lab.person.call('policy.stats', {})
    const promoted = await lab.person.call('policy.promote', { id: candidate.id })
    const rolledBack = await lab.person.call('policy.rollback', {})
    return {
      trials: out,
      checks: {
        replayAddsNote: replay.tasks.every(
          (task) => task.after.includes(POLICY_NOTE) && !task.before.includes(POLICY_NOTE)
        ),
        stats,
        promoted: promoted.id,
        rolledBackTo: rolledBack.id,
        activeAfter: (await lab.person.call('reasoner.status', {})).activePolicy
      }
    }
  }
}

const D: Study = {
  id: 'D',
  title: 'Pause, restart and resume',
  question:
    'Does a mission paused mid-run survive a service restart without losing a task or charging a turn twice?',
  async run(lab, trials) {
    const out: Trial[] = []
    for (let trial = 1; trial <= trials; trial++) {
      for (const restart of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- missions in a study run one at a time
        const mission = await lab.start('slow', BUDGET)
        const engine = () => lab.service.engine
        // oxlint-disable-next-line no-await-in-loop -- waits for the agent to be running
        await waitFor(
          () =>
            engine()
              .missionDetail(mission.id)
              .attempts.some((item) => item.state === 'running'),
          30_000
        )
        // oxlint-disable-next-line no-await-in-loop -- steps happen in order
        await lab.person.call('mission.pause', { mission: mission.id })
        if (restart) {
          // oxlint-disable-next-line no-await-in-loop -- steps happen in order
          await lab.restart()
        }
        // oxlint-disable-next-line no-await-in-loop -- steps happen in order
        await lab.person.call('mission.resume', { mission: mission.id })
        // oxlint-disable-next-line no-await-in-loop -- steps happen in order
        const record = await lab.settle(mission.id)
        const charged = record.attempts.filter((item) => item.chargedTurn).length
        out.push({
          ...record,
          arm: restart ? 'pause-restart-resume' : 'pause-resume',
          trial,
          expected: lab.label === 'live' ? null : 'verified',
          notes: { chargedAttempts: charged, turnsMatchCharges: charged === record.turns }
        })
      }
    }
    return {
      trials: out,
      checks: { everyTurnChargedOnce: out.every((item) => item.notes?.turnsMatchCharges === true) }
    }
  }
}

export const STUDIES: Record<StudyId, Study> = { A, B, C, D }
