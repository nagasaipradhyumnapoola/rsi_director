import type { MissionEvent, MissionState, TaskState } from './contract.js'
import type { DirectorDb } from './db.js'
import { eventFrom, getMission, getTask } from './records.js'
import { checkMission, checkTask, isMissionTerminal } from './transitions.js'

export type NewEvent = {
  missionId: string
  type: string
  source?: string
  payload?: Record<string, unknown>
  /** Events with the same key are recorded once; a repeat returns null. */
  dedupeKey?: string
}

/**
 * Appends to a mission's log and bumps its revision. Every change the engine makes goes through
 * here, so the log is the full story and the revision moves whenever anything does.
 */
export function appendEvent(db: DirectorDb, event: NewEvent): number | null {
  if (event.dedupeKey && db.get('SELECT 1 FROM events WHERE dedupe_key = ?', event.dedupeKey)) {
    return null
  }
  const now = db.now()
  const row = db.get(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE mission_id = ?',
    event.missionId
  )
  const seq = Number(row?.next ?? 1)
  db.run(
    'INSERT INTO events (mission_id, seq, type, source, payload, at, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
    event.missionId,
    seq,
    event.type,
    event.source ?? 'director',
    JSON.stringify(event.payload ?? {}),
    now,
    event.dedupeKey ?? null
  )
  db.run(
    'UPDATE missions SET revision = revision + 1, updated_at = ? WHERE id = ?',
    now,
    event.missionId
  )
  return seq
}

export function listEvents(
  db: DirectorDb,
  missionId: string,
  after = 0,
  limit = 500
): MissionEvent[] {
  return db
    .all(
      'SELECT * FROM events WHERE mission_id = ? AND seq > ? ORDER BY seq LIMIT ?',
      missionId,
      after,
      limit
    )
    .map(eventFrom)
}

export function countEvents(db: DirectorDb, missionId: string, type: string): number {
  const row = db.get(
    'SELECT COUNT(*) AS n FROM events WHERE mission_id = ? AND type = ?',
    missionId,
    type
  )
  return Number(row?.n ?? 0)
}

export function setMissionState(
  db: DirectorDb,
  missionId: string,
  to: MissionState,
  reason: string | null = null
): void {
  const mission = getMission(db, missionId)
  checkMission(mission.state, to)
  const now = db.now()
  db.run(
    `UPDATE missions SET state = ?, state_reason = ?,
       started_at = CASE WHEN ? = 'running' THEN COALESCE(started_at, ?) ELSE started_at END,
       ended_at = ?
     WHERE id = ?`,
    to,
    reason,
    to,
    now,
    isMissionTerminal(to) ? now : null,
    missionId
  )
  appendEvent(db, {
    missionId,
    type: 'mission.state',
    payload: { from: mission.state, to, reason }
  })
}

export function setTaskState(
  db: DirectorDb,
  taskId: string,
  to: TaskState,
  reason: string | null = null
): void {
  const task = getTask(db, taskId)
  checkTask(task.state, to, `Task ${task.key}`)
  db.run('UPDATE tasks SET state = ?, state_reason = ? WHERE id = ?', to, reason, taskId)
  appendEvent(db, {
    missionId: task.missionId,
    type: 'task.state',
    payload: { task: task.key, from: task.state, to, reason }
  })
}
