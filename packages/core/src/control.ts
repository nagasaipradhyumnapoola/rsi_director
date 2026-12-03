import type { BudgetLimits, Mission } from './contract.js'
import type { DirectorDb } from './db.js'
import { budgetRoom, budgetStatus, budgetWidens, settle } from './budget.js'
import { DirectorError } from './errors.js'
import { appendEvent, setMissionState, setTaskState } from './events.js'
import { validateBudget } from './missions.js'
import { rollup } from './progress.js'
import { attemptsWhere, getMission, listTasks } from './records.js'
import { isMissionTerminal, isTaskTerminal } from './transitions.js'

/** What only a person may do, and where they do it. */
export function personRequired(action: string): DirectorError {
  return new DirectorError(
    'approval_required',
    `Only a person can ${action}. Do it from the Director desktop app, or turn on terminal approvals there and give the code it shows when --code asks for it.`
  )
}

/** Stops new work from starting. Work already sent runs to its end. */
export function pauseMission(db: DirectorDb, missionId: string, reason: string | null): Mission {
  return db.tx(() => {
    setMissionState(db, missionId, 'paused', reason)
    return getMission(db, missionId)
  })
}

export function resumeMission(db: DirectorDb, missionId: string): Mission {
  return db.tx(() => {
    const mission = getMission(db, missionId)
    if (mission.state !== 'paused') {
      throw new DirectorError('invalid_transition', `The mission is ${mission.state}, not paused.`)
    }
    setMissionState(db, missionId, mission.startedAt ? 'running' : 'queued', 'resumed')
    rollup(db, missionId)
    return getMission(db, missionId)
  })
}

export type CancelResult = {
  mission: Mission
  /** Operations already with a provider; the caller asks each provider to stop them. */
  inFlight: string[]
}

export function cancelMission(
  db: DirectorDb,
  missionId: string,
  reason: string | null
): CancelResult {
  return db.tx(() => {
    const mission = getMission(db, missionId)
    if (isMissionTerminal(mission.state)) {
      throw new DirectorError('invalid_transition', `The mission is already ${mission.state}.`)
    }
    for (const attempt of attemptsWhere(
      db,
      "a.mission_id = ? AND a.state = 'claimed'",
      missionId
    )) {
      db.run(
        "UPDATE attempts SET state = 'cancelled', ended_at = ?, end_reason = 'mission cancelled' WHERE id = ?",
        db.now(),
        attempt.id
      )
      settle(db, attempt, false)
    }
    for (const task of listTasks(db, missionId).filter((item) => !isTaskTerminal(item.state))) {
      setTaskState(db, task.id, 'cancelled', 'mission cancelled')
    }
    setMissionState(db, missionId, 'cancelled', reason)
    const inFlight = attemptsWhere(
      db,
      "a.mission_id = ? AND a.state IN ('sending', 'accepted', 'running', 'unknown')",
      missionId
    ).map((attempt) => attempt.operationId)
    return { mission: getMission(db, missionId), inFlight }
  })
}

/**
 * Changes a mission's limits. Raising one needs a person (`allowWiden`), checked here inside the
 * same transaction as the write, so no change can slip in between check and update. A blocked
 * mission that now has room runs again.
 */
export function updateBudget(
  db: DirectorDb,
  missionId: string,
  patch: Partial<BudgetLimits>,
  allowWiden: boolean
): Mission {
  return db.tx(() => {
    const mission = getMission(db, missionId)
    if (isMissionTerminal(mission.state)) {
      throw new DirectorError('invalid_transition', `The mission is already ${mission.state}.`)
    }
    if (!allowWiden && budgetWidens(mission.budget, patch)) {
      throw personRequired('raise a budget')
    }
    const next = validateBudget({ ...mission.budget, ...patch })
    db.run('UPDATE missions SET budget = ? WHERE id = ?', JSON.stringify(next), missionId)
    appendEvent(db, { missionId, type: 'budget.updated', payload: { ...patch } })
    if (mission.state === 'blocked' && !budgetRoom(budgetStatus(db, missionId))) {
      setMissionState(db, missionId, 'running', 'budget raised')
    }
    return getMission(db, missionId)
  })
}
