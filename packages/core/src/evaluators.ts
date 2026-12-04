import { isAbsolute } from 'node:path'
import type { DirectorDb } from './db.js'
import { invalid } from './errors.js'
import { findProject } from './projects.js'

/** One check the evaluator runs on a candidate, such as a test suite. */
export type Check = {
  name: string
  /** A bare program name looked up on PATH, or an absolute path. Never a shell line. */
  program: string
  args: string[]
  timeoutMinutes: number
  /** A required check counts against a candidate even if it already failed at the start. */
  required: boolean
}

export type EvaluatorConfig = {
  checks: Check[]
  /** Paths restored from the mission's start commit before checks run; workers cannot change them. */
  protectedPaths: string[]
  /** Field names, beyond the built-in ones, whose values are redacted in exported evidence. */
  sensitiveFields: string[]
}

export type Evaluator = EvaluatorConfig & {
  projectId: string
  version: number
  updatedAt: string
  updatedBy: string
}

const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const FIELD = /^[A-Za-z0-9_.-]{1,64}$/

const list = (value: unknown, what: string, max: number): unknown[] => {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || value.length > max) {
    throw invalid(`${what} must be a list of at most ${max}.`)
  }
  return value
}

const textOf = (value: unknown, what: string, max: number): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw invalid(`${what} must be text of 1 to ${max} characters.`)
  }
  return value
}

/** A repository-relative path that cannot climb out of the repository. */
function protectedPath(value: unknown): string {
  const path = textOf(value, 'A protected path', 500).replace(/\\/g, '/').replace(/\/+$/, '')
  if (
    isAbsolute(path) ||
    /^[A-Za-z]:/.test(path) ||
    path.split('/').some((part) => part === '..')
  ) {
    throw invalid(`Protected paths are relative to the repository and stay inside it: ${path}.`)
  }
  return path.replace(/^\.\//, '')
}

function check(value: unknown, index: number): Check {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`Check ${index + 1} must be an object.`)
  }
  const raw = value as Record<string, unknown>
  const name = textOf(raw.name, `Check ${index + 1}'s name`, 64)
  if (!CHECK_NAME.test(name)) {
    throw invalid(`Check names use letters, digits, dot, dash and underscore: ${name}.`)
  }
  const program = textOf(raw.program, `Check ${name}'s program`, 500)
  if (!isAbsolute(program) && /[\\/]/.test(program)) {
    throw invalid(`Check ${name}'s program must be a bare name on PATH or an absolute path.`)
  }
  const timeout = raw.timeoutMinutes ?? 10
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 120) {
    throw invalid(`Check ${name}'s timeoutMinutes must be a whole number from 1 to 120.`)
  }
  return {
    name,
    program,
    args: list(raw.args, `Check ${name}'s args`, 50).map((arg) => {
      if (typeof arg !== 'string' || arg.length > 1_000) {
        throw invalid(`Check ${name}'s args must be text of at most 1000 characters.`)
      }
      return arg
    }),
    timeoutMinutes: timeout,
    required: raw.required === true
  }
}

export function validateEvaluator(value: unknown): EvaluatorConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(
      'The evaluator must be an object with checks, protectedPaths and sensitiveFields.'
    )
  }
  const raw = value as Record<string, unknown>
  const checks = list(raw.checks, 'checks', 20).map(check)
  if (checks.length === 0) {
    throw invalid('The evaluator needs at least one check.')
  }
  if (new Set(checks.map((item) => item.name)).size !== checks.length) {
    throw invalid('Check names must be unique.')
  }
  const sensitiveFields = list(raw.sensitiveFields, 'sensitiveFields', 50).map((field) => {
    const name = textOf(field, 'A sensitive field', 64)
    if (!FIELD.test(name)) {
      throw invalid(`Sensitive field names use letters, digits, dot, dash and underscore: ${name}.`)
    }
    return name
  })
  return {
    checks,
    protectedPaths: [
      ...new Set(list(raw.protectedPaths, 'protectedPaths', 100).map(protectedPath))
    ],
    sensitiveFields
  }
}

export function getEvaluator(db: DirectorDb, projectRef: string): Evaluator | null {
  const project = findProject(db, projectRef)
  const row = db.get('SELECT * FROM evaluators WHERE project_id = ?', project.id)
  if (!row) {
    return null
  }
  return {
    ...(JSON.parse(String(row.config)) as EvaluatorConfig),
    projectId: project.id,
    version: Number(row.version),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by)
  }
}

/** Replaces a project's evaluator. The caller has already checked that a person asked. */
export function setEvaluator(
  db: DirectorDb,
  projectRef: string,
  value: unknown,
  updatedBy: string
): Evaluator {
  const config = validateEvaluator(value)
  const project = findProject(db, projectRef)
  const version = (getEvaluator(db, project.id)?.version ?? 0) + 1
  db.run(
    `INSERT INTO evaluators (project_id, config, version, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET config = excluded.config, version = excluded.version,
       updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    project.id,
    JSON.stringify(config),
    version,
    db.now(),
    updatedBy
  )
  return getEvaluator(db, project.id) as Evaluator
}

/** Each check's result at the mission's start commit, or null before it was measured. */
export function getBaseline(db: DirectorDb, missionId: string): Record<string, boolean> | null {
  const rows = db.all('SELECT check_name, passed FROM baselines WHERE mission_id = ?', missionId)
  if (rows.length === 0) {
    return null
  }
  return Object.fromEntries(rows.map((row) => [String(row.check_name), Number(row.passed) === 1]))
}

export function recordBaseline(
  db: DirectorDb,
  missionId: string,
  results: Record<string, boolean>
): void {
  for (const [name, passed] of Object.entries(results)) {
    db.run(
      'INSERT OR REPLACE INTO baselines (mission_id, check_name, passed) VALUES (?, ?, ?)',
      missionId,
      name,
      passed ? 1 : 0
    )
  }
}
