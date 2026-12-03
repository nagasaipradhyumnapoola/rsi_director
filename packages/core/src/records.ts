import { randomUUID } from 'node:crypto'
import type {
  Approval,
  Attempt,
  AttemptState,
  BudgetLimits,
  Handoff,
  Mission,
  MissionEvent,
  MissionState,
  Project,
  Task,
  TaskState
} from './contract.js'
import { json, num, optJson, optNum, optText, text, type DirectorDb, type Row } from './db.js'
import { notFound } from './errors.js'

export function newId(prefix: string, length = 16): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, length)}`
}

export function projectFrom(row: Row): Project {
  return {
    id: text(row, 'id'),
    name: text(row, 'name'),
    repoRoot: text(row, 'repo_root'),
    createdAt: text(row, 'created_at')
  }
}

export function missionFrom(row: Row): Mission {
  return {
    id: text(row, 'id'),
    projectId: text(row, 'project_id'),
    goal: text(row, 'goal'),
    outcomes: json<string[]>(row, 'outcomes'),
    provider: text(row, 'provider'),
    providerOptions: json<Record<string, unknown>>(row, 'provider_options'),
    policyVersion: text(row, 'policy_version'),
    state: text(row, 'state') as MissionState,
    stateReason: optText(row, 'state_reason'),
    startCommit: optText(row, 'start_commit'),
    budget: json<BudgetLimits>(row, 'budget'),
    revision: num(row, 'revision'),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
    startedAt: optText(row, 'started_at'),
    endedAt: optText(row, 'ended_at')
  }
}

export function taskFrom(row: Row): Task {
  return {
    id: text(row, 'id'),
    missionId: text(row, 'mission_id'),
    key: text(row, 'key'),
    title: text(row, 'title'),
    spec: text(row, 'spec'),
    dependsOn: json<string[]>(row, 'depends_on'),
    writeScope: json<string[]>(row, 'write_scope'),
    state: text(row, 'state') as TaskState,
    stateReason: optText(row, 'state_reason'),
    handoff: optJson<Handoff>(row, 'handoff'),
    position: num(row, 'position')
  }
}

const ATTEMPT_SELECT =
  'SELECT a.*, t.key AS task_key FROM attempts a JOIN tasks t ON t.id = a.task_id'

export function attemptFrom(row: Row): Attempt {
  return {
    id: text(row, 'id'),
    missionId: text(row, 'mission_id'),
    taskId: text(row, 'task_id'),
    taskKey: text(row, 'task_key'),
    number: num(row, 'number'),
    operationId: text(row, 'operation_id'),
    provider: text(row, 'provider'),
    state: text(row, 'state') as AttemptState,
    sendCount: num(row, 'send_count'),
    receipt: optJson<Record<string, unknown>>(row, 'receipt'),
    held: num(row, 'held') === 1,
    reservedUsd: num(row, 'reserved_usd'),
    reportedUsd: optNum(row, 'reported_usd'),
    chargedUsd: optNum(row, 'charged_usd'),
    chargedTurn: num(row, 'charged_turn') === 1,
    inputTokens: num(row, 'input_tokens'),
    outputTokens: num(row, 'output_tokens'),
    createdAt: text(row, 'created_at'),
    endedAt: optText(row, 'ended_at'),
    endReason: optText(row, 'end_reason')
  }
}

export function approvalFrom(row: Row): Approval {
  return {
    id: text(row, 'id'),
    missionId: text(row, 'mission_id'),
    action: text(row, 'action') as Approval['action'],
    subject: json<Record<string, string>>(row, 'subject'),
    subjectHash: text(row, 'subject_hash'),
    state: text(row, 'state') as Approval['state'],
    requestedAt: text(row, 'requested_at'),
    expiresAt: text(row, 'expires_at'),
    decidedAt: optText(row, 'decided_at'),
    decidedBy: optText(row, 'decided_by')
  }
}

export function eventFrom(row: Row): MissionEvent {
  return {
    missionId: text(row, 'mission_id'),
    seq: num(row, 'seq'),
    type: text(row, 'type'),
    source: text(row, 'source'),
    payload: json<Record<string, unknown>>(row, 'payload'),
    at: text(row, 'at')
  }
}

export function getMission(db: DirectorDb, id: string): Mission {
  const row = db.get('SELECT * FROM missions WHERE id = ?', id)
  if (!row) {
    throw notFound(`No mission ${id}. Run director list to see missions.`)
  }
  return missionFrom(row)
}

export function listTasks(db: DirectorDb, missionId: string): Task[] {
  return db
    .all('SELECT * FROM tasks WHERE mission_id = ? ORDER BY position', missionId)
    .map(taskFrom)
}

export function getTask(db: DirectorDb, id: string): Task {
  const row = db.get('SELECT * FROM tasks WHERE id = ?', id)
  if (!row) {
    throw notFound(`No task ${id}.`)
  }
  return taskFrom(row)
}

export function listAttempts(db: DirectorDb, missionId: string): Attempt[] {
  return db
    .all(`${ATTEMPT_SELECT} WHERE a.mission_id = ? ORDER BY a.created_at, a.number`, missionId)
    .map(attemptFrom)
}

export function getAttempt(db: DirectorDb, operationId: string): Attempt {
  const row = db.get(`${ATTEMPT_SELECT} WHERE a.operation_id = ?`, operationId)
  if (!row) {
    throw notFound(`No dispatch ${operationId}.`)
  }
  return attemptFrom(row)
}

export function attemptsWhere(db: DirectorDb, where: string, ...params: string[]): Attempt[] {
  return db
    .all(`${ATTEMPT_SELECT} WHERE ${where} ORDER BY a.created_at`, ...params)
    .map(attemptFrom)
}
