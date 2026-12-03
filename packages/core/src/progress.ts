import type { Task, Verdict } from './contract.js'
import type { DirectorDb } from './db.js'
import { DirectorError } from './errors.js'
import { appendEvent, setMissionState, setTaskState } from './events.js'
import { getMission, getTask, listTasks } from './records.js'
import { isMissionTerminal } from './transitions.js'

/** Sends a task back for another attempt while its retries last; otherwise fails it. */
export function retryOrFail(db: DirectorDb, task: Task, reason: string): void {
  const mission = getMission(db, task.missionId)
  const row = db.get('SELECT COUNT(*) AS n FROM attempts WHERE task_id = ?', task.id)
  const attempts = Number(row?.n ?? 0)
  if (attempts <= mission.budget.maxRetriesPerTask) {
    setTaskState(db, task.id, 'pending', reason)
  } else {
    setTaskState(db, task.id, 'failed', `${reason}; no retries left after ${attempts} attempts`)
  }
}

/**
 * Moves the mission on from its tasks: all passed means the mission is verified next; a failed
 * task fails the mission once nothing is still running.
 */
export function rollup(db: DirectorDb, missionId: string): void {
  const mission = getMission(db, missionId)
  if (isMissionTerminal(mission.state) || mission.state === 'verifying') {
    return
  }
  const tasks = listTasks(db, missionId)
  const failed = tasks.find((task) => task.state === 'failed')
  if (failed) {
    const active = db.get(
      'SELECT COUNT(*) AS n FROM attempts WHERE mission_id = ? AND held = 1',
      missionId
    )
    if (Number(active?.n ?? 0) > 0) {
      return
    }
    for (const task of tasks.filter((item) => item.state === 'pending')) {
      setTaskState(db, task.id, 'blocked', `task ${failed.key} failed`)
    }
    setMissionState(db, missionId, 'failed', `task ${failed.key} failed`)
    return
  }
  if (tasks.every((task) => task.state === 'passed') && mission.state !== 'paused') {
    setMissionState(db, missionId, 'verifying', 'all tasks passed')
  }
}

export function beginTaskVerification(db: DirectorDb, taskId: string): Task {
  return db.tx(() => {
    setTaskState(db, taskId, 'verifying')
    return getTask(db, taskId)
  })
}

/** A failed verdict sends the task back for another attempt while its retries last. */
export function recordTaskVerdict(db: DirectorDb, taskId: string, verdict: Verdict): Task {
  return db.tx(() => {
    const task = getTask(db, taskId)
    if (task.state !== 'verifying' && task.state !== 'candidate') {
      throw new DirectorError(
        'invalid_transition',
        `Task ${task.key} is ${task.state}; nothing to verify.`
      )
    }
    appendEvent(db, {
      missionId: task.missionId,
      type: verdict.passed ? 'verify.task_passed' : 'verify.task_failed',
      source: verdict.evaluator,
      payload: { task: task.key, ...verdict }
    })
    if (task.state === 'candidate') {
      setTaskState(db, taskId, 'verifying')
    }
    if (verdict.passed) {
      setTaskState(db, taskId, 'passed')
    } else {
      retryOrFail(
        db,
        task,
        `verification failed: ${verdict.newFailures.join(', ') || 'no reason given'}`
      )
    }
    rollup(db, task.missionId)
    return getTask(db, taskId)
  })
}

export function recordMissionVerdict(db: DirectorDb, missionId: string, verdict: Verdict): void {
  db.tx(() => {
    const mission = getMission(db, missionId)
    if (mission.state !== 'verifying') {
      throw new DirectorError(
        'invalid_transition',
        `The mission is ${mission.state}, not verifying.`
      )
    }
    appendEvent(db, {
      missionId,
      type: verdict.passed ? 'verify.mission_passed' : 'verify.mission_failed',
      source: verdict.evaluator,
      payload: { ...verdict }
    })
    setMissionState(
      db,
      missionId,
      verdict.passed ? 'verified' : 'failed',
      verdict.passed
        ? `candidate ${verdict.candidateVersion ?? 'unnamed'}`
        : `verification failed: ${verdict.newFailures.join(', ') || 'no reason given'}`
    )
  })
}

/** A verdict someone asked for by hand. Recorded for the evidence; it changes no state. */
export function recordManualVerdict(db: DirectorDb, missionId: string, verdict: Verdict): void {
  db.tx(() => {
    getMission(db, missionId)
    appendEvent(db, {
      missionId,
      type: verdict.passed ? 'verify.manual_passed' : 'verify.manual_failed',
      source: verdict.evaluator,
      payload: { ...verdict }
    })
  })
}
