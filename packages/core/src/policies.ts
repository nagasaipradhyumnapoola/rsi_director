import { DEFAULT_BUDGET, type BudgetLimits } from './contract.js'
import type { DirectorDb, Row } from './db.js'
import { DirectorError, invalid } from './errors.js'

/**
 * How Director works, as far as the self-improvement loop may tune it. A policy only ever adds
 * guidance or narrows limits: it cannot raise a budget past the built-in defaults.
 */
export type Policy = {
  /** Lines added to every task's instructions. */
  notes: string[]
  /** Limits for missions started without their own; each at most the built-in default. */
  budget: Partial<BudgetLimits>
  /** Characters of project memory each task may carry. */
  packChars: number
}

export type PolicyState = 'candidate' | 'active' | 'retired'

export type PolicyVersion = {
  id: string
  parent: string | null
  policy: Policy
  state: PolicyState
  /** Why this version exists, such as the proposal it came from. */
  note: string
  createdAt: string
  createdBy: string
  promotedAt: string | null
  promotedBy: string | null
}

export const STARTING_POLICY: Policy = { notes: [], budget: {}, packChars: 4_000 }

const BUDGET_KEYS = Object.keys(DEFAULT_BUDGET) as Array<keyof BudgetLimits>

export function validatePolicy(value: unknown): Policy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('A policy is an object with notes, budget and packChars.')
  }
  const raw = value as Record<string, unknown>
  const notes = raw.notes ?? []
  if (!Array.isArray(notes) || notes.length > 20) {
    throw invalid('A policy has at most 20 notes.')
  }
  for (const note of notes) {
    if (typeof note !== 'string' || note.trim().length === 0 || note.length > 300) {
      throw invalid('Each policy note is text of 1 to 300 characters.')
    }
  }
  const budget = (raw.budget ?? {}) as Record<string, unknown>
  if (typeof budget !== 'object' || Array.isArray(budget)) {
    throw invalid('A policy budget is an object of limits.')
  }
  for (const [key, limit] of Object.entries(budget)) {
    const name = key as keyof BudgetLimits
    if (!BUDGET_KEYS.includes(name)) {
      throw invalid(`Unknown budget limit ${key}.`)
    }
    if (typeof limit !== 'number' || !(limit > 0) || limit > DEFAULT_BUDGET[name]) {
      throw invalid(`A policy may only narrow ${key}: at most ${DEFAULT_BUDGET[name]}.`)
    }
  }
  const packChars = raw.packChars ?? STARTING_POLICY.packChars
  if (
    typeof packChars !== 'number' ||
    !Number.isInteger(packChars) ||
    packChars < 0 ||
    packChars > 8_000
  ) {
    throw invalid('packChars is a whole number from 0 to 8000.')
  }
  return {
    notes: (notes as string[]).map((note) => note.trim()),
    budget: budget as Partial<BudgetLimits>,
    packChars
  }
}

function versionFrom(row: Row): PolicyVersion {
  return {
    id: String(row.id),
    parent: row.parent === null ? null : String(row.parent),
    policy: JSON.parse(String(row.policy)) as Policy,
    state: String(row.state) as PolicyState,
    note: String(row.note),
    createdAt: String(row.created_at),
    createdBy: String(row.created_by),
    promotedAt: row.promoted_at === null ? null : String(row.promoted_at),
    promotedBy: row.promoted_by === null ? null : String(row.promoted_by)
  }
}

/** The starting version, made on first use so every database has exactly one active policy. */
function ensureStart(db: DirectorDb): void {
  if (!db.get('SELECT id FROM policy_versions LIMIT 1')) {
    const now = db.now()
    db.run(
      `INSERT INTO policy_versions (id, parent, policy, state, note, created_at, created_by,
         promoted_at, promoted_by)
       VALUES ('v0', NULL, ?, 'active', 'The starting policy.', ?, 'director', ?, 'director')`,
      JSON.stringify(STARTING_POLICY),
      now,
      now
    )
  }
}

export function getPolicy(db: DirectorDb, id: string): PolicyVersion {
  ensureStart(db)
  const row = db.get('SELECT * FROM policy_versions WHERE id = ?', id)
  if (!row) {
    throw new DirectorError('not_found', `No policy version ${id}.`)
  }
  return versionFrom(row)
}

export function activePolicy(db: DirectorDb): PolicyVersion {
  ensureStart(db)
  return versionFrom(db.get(`SELECT * FROM policy_versions WHERE state = 'active'`) as Row)
}

export function listPolicies(db: DirectorDb): PolicyVersion[] {
  ensureStart(db)
  return db
    .all('SELECT * FROM policy_versions ORDER BY CAST(SUBSTR(id, 2) AS INTEGER) DESC')
    .map(versionFrom)
}

/** A new candidate: its parent's policy with `patch` applied. Missions use it only in experiments. */
export function createCandidate(
  db: DirectorDb,
  parentId: string,
  patch: unknown,
  note: string,
  by: string
): PolicyVersion {
  const parent = getPolicy(db, parentId)
  const changes = (patch && typeof patch === 'object' ? patch : {}) as Partial<Policy>
  const policy = validatePolicy({
    ...parent.policy,
    ...changes,
    budget: { ...parent.policy.budget, ...changes.budget }
  })
  const count = Number(db.get('SELECT COUNT(*) AS n FROM policy_versions')?.n ?? 0)
  const id = `v${count}`
  db.run(
    `INSERT INTO policy_versions (id, parent, policy, state, note, created_at, created_by)
     VALUES (?, ?, ?, 'candidate', ?, ?, ?)`,
    id,
    parent.id,
    JSON.stringify(policy),
    note.slice(0, 500),
    db.now(),
    by
  )
  return getPolicy(db, id)
}

/**
 * Makes a version the active one and retires the one before. Promoting a retired version is how a
 * person rolls back.
 */
export function promotePolicy(db: DirectorDb, id: string, by: string): PolicyVersion {
  const target = getPolicy(db, id)
  if (target.state === 'active') {
    return target
  }
  db.run(`UPDATE policy_versions SET state = 'retired' WHERE state = 'active'`)
  db.run(
    `UPDATE policy_versions SET state = 'active', promoted_at = ?, promoted_by = ? WHERE id = ?`,
    db.now(),
    by,
    id
  )
  return getPolicy(db, id)
}
