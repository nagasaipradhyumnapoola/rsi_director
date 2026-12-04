import { DEFAULT_BUDGET, type BudgetLimits, type Mission, type TaskSpec } from './contract.js'
import type { DirectorDb } from './db.js'
import { invalid, notFound } from './errors.js'
import { appendEvent } from './events.js'
import { findProject } from './projects.js'
import { getMission, missionFrom, newId } from './records.js'

export type NewMission = {
  project: string
  goal: string
  outcomes?: string[]
  tasks: TaskSpec[]
  provider: string
  providerOptions?: Record<string, unknown>
  policyVersion: string
  startCommit?: string | null
  budget?: Partial<BudgetLimits>
}

const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const MAX_TASKS = 100

function whole(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${name} must be a whole number from ${min} to ${max}; got ${value}.`)
  }
}

function amount(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 100_000) {
    throw invalid(`${name} must be from 0 to 100000; got ${value}.`)
  }
}

export function validateBudget(limits: BudgetLimits): BudgetLimits {
  whole(limits.maxTurns, 1, 10_000, 'maxTurns')
  whole(limits.maxRetriesPerTask, 0, 100, 'maxRetriesPerTask')
  whole(limits.maxParallelWorkers, 1, 16, 'maxParallelWorkers')
  whole(limits.maxMinutes, 1, 7 * 24 * 60, 'maxMinutes')
  amount(limits.maxUsd, 'maxUsd')
  amount(limits.estimatedUsdPerTurn, 'estimatedUsdPerTurn')
  return limits
}

/** Checks that keys are unique, dependencies exist, and nothing depends on itself in a loop. */
export function validateTasks(tasks: TaskSpec[]): void {
  if (tasks.length === 0 || tasks.length > MAX_TASKS) {
    throw invalid(`A mission has 1 to ${MAX_TASKS} tasks; got ${tasks.length}.`)
  }
  const keys = new Set<string>()
  for (const task of tasks) {
    if (!TASK_KEY.test(task.key)) {
      throw invalid(`Task keys use letters, digits, dash and underscore: ${task.key}.`)
    }
    if (keys.has(task.key)) {
      throw invalid(`Two tasks share the key ${task.key}.`)
    }
    keys.add(task.key)
    if (!task.title.trim() || !task.spec.trim()) {
      throw invalid(`Task ${task.key} needs a title and a spec.`)
    }
  }
  const byKey = new Map(tasks.map((task) => [task.key, task]))
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (!byKey.has(dep)) {
        throw invalid(`Task ${task.key} depends on ${dep}, which is not in this mission.`)
      }
    }
  }
  const done = new Set<string>()
  const visiting = new Set<string>()
  const visit = (key: string, path: string[]): void => {
    if (done.has(key)) {
      return
    }
    if (visiting.has(key)) {
      throw invalid(`Tasks depend on each other in a loop: ${[...path, key].join(' -> ')}.`)
    }
    visiting.add(key)
    for (const dep of byKey.get(key)?.dependsOn ?? []) {
      visit(dep, [...path, key])
    }
    visiting.delete(key)
    done.add(key)
  }
  for (const task of tasks) {
    visit(task.key, [])
  }
}

const MAX_OPTIONS_BYTES = 64 * 1024

function providerOptionsText(options: Record<string, unknown> | undefined): string {
  if (options === undefined) {
    return '{}'
  }
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw invalid('Provider options must be an object.')
  }
  const text = JSON.stringify(options)
  if (Buffer.byteLength(text) > MAX_OPTIONS_BYTES) {
    throw invalid('Provider options must be at most 64 KiB of JSON.')
  }
  return text
}

export function createMission(db: DirectorDb, input: NewMission): Mission {
  const goal = input.goal.trim()
  if (!goal || goal.length > 4_000) {
    throw invalid('A mission needs a goal of at most 4000 characters.')
  }
  validateTasks(input.tasks)
  const options = providerOptionsText(input.providerOptions)
  const budget = validateBudget({ ...DEFAULT_BUDGET, ...input.budget })
  return db.tx(() => {
    const project = findProject(db, input.project)
    const id = newId('msn')
    const now = db.now()
    db.run(
      `INSERT INTO missions (id, project_id, goal, outcomes, provider, provider_options,
         policy_version, state, start_commit, budget, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      id,
      project.id,
      goal,
      JSON.stringify(input.outcomes ?? []),
      input.provider,
      options,
      input.policyVersion,
      input.startCommit ?? null,
      JSON.stringify(budget),
      now,
      now
    )
    input.tasks.forEach((task, position) => {
      db.run(
        `INSERT INTO tasks (id, mission_id, key, title, spec, depends_on, write_scope, state, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        newId('tsk'),
        id,
        task.key,
        task.title,
        task.spec,
        JSON.stringify(task.dependsOn),
        JSON.stringify(task.writeScope),
        position
      )
    })
    appendEvent(db, {
      missionId: id,
      type: 'mission.created',
      payload: { project: project.name, provider: input.provider, tasks: input.tasks.length }
    })
    return getMission(db, id)
  })
}

export function listMissions(db: DirectorDb, limit = 200): Mission[] {
  return db
    .all('SELECT * FROM missions ORDER BY created_at DESC, rowid DESC LIMIT ?', limit)
    .map(missionFrom)
}

/** Finds a mission by its ID or by a prefix of at least 4 characters that only it has. */
export function resolveMission(db: DirectorDb, ref: string): Mission {
  const exact = db.get('SELECT * FROM missions WHERE id = ?', ref)
  if (exact) {
    return missionFrom(exact)
  }
  if (ref.length >= 4) {
    const rows = db.all(
      'SELECT * FROM missions WHERE substr(id, 1, ?) = ? LIMIT 2',
      ref.length,
      ref
    )
    if (rows.length === 1 && rows[0]) {
      return missionFrom(rows[0])
    }
    if (rows.length > 1) {
      throw invalid(`More than one mission starts with ${ref}. Use more of the ID.`)
    }
  }
  throw notFound(`No mission ${ref}. Run director list to see missions.`)
}
