import type { DirectorDb, Row } from './db.js'
import { DirectorError, invalid } from './errors.js'
import { findProject } from './projects.js'
import { newId } from './records.js'

export const MEMORY_KINDS = ['fact', 'convention', 'pitfall', 'outcome'] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]

/** proposed: from a mission, waiting for a person. active: goes into context packs. */
export type MemoryState = 'proposed' | 'active' | 'forgotten'

export type MemoryEntry = {
  id: string
  projectId: string
  kind: MemoryKind
  text: string
  state: MemoryState
  pinned: boolean
  /** `person` or `mission:<id>`. */
  source: string
  createdAt: string
  createdBy: string
  decidedAt: string | null
  decidedBy: string | null
  /** The entry a compaction folded this one into. */
  replacedBy: string | null
}

const MAX_TEXT = 2_000
/** Waiting proposals per project; older ones are dropped as new ones arrive. */
const MAX_PROPOSED = 50

function entryFrom(row: Row): MemoryEntry {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    kind: String(row.kind) as MemoryKind,
    text: String(row.text),
    state: String(row.state) as MemoryState,
    pinned: Number(row.pinned) === 1,
    source: String(row.source),
    createdAt: String(row.created_at),
    createdBy: String(row.created_by),
    decidedAt: row.decided_at === null ? null : String(row.decided_at),
    decidedBy: row.decided_by === null ? null : String(row.decided_by),
    replacedBy: row.replaced_by === null ? null : String(row.replaced_by)
  }
}

function kindOf(value: unknown): MemoryKind {
  if (!MEMORY_KINDS.includes(value as MemoryKind)) {
    throw invalid(`A memory entry's kind is one of ${MEMORY_KINDS.join(', ')}.`)
  }
  return value as MemoryKind
}

function textOf(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0 || text.length > MAX_TEXT) {
    throw invalid(`A memory entry is text of 1 to ${MAX_TEXT} characters.`)
  }
  return text
}

export function getMemory(db: DirectorDb, id: string): MemoryEntry {
  const row = db.get('SELECT * FROM memory_entries WHERE id = ?', id)
  if (!row) {
    throw new DirectorError('not_found', `No memory entry ${id}.`)
  }
  return entryFrom(row)
}

export function listMemory(
  db: DirectorDb,
  projectRef: string,
  states: readonly MemoryState[] = ['proposed', 'active']
): MemoryEntry[] {
  const project = findProject(db, projectRef)
  return db
    .all(
      `SELECT * FROM memory_entries WHERE project_id = ? AND state IN (${states.map(() => '?').join(', ')})
       ORDER BY pinned DESC, created_at DESC, id`,
      project.id,
      ...states
    )
    .map(entryFrom)
}

function insert(
  db: DirectorDb,
  projectId: string,
  fields: { kind: MemoryKind; text: string; state: MemoryState; source: string; by: string }
): MemoryEntry {
  const id = newId('mem')
  const now = db.now()
  const decided = fields.state === 'active'
  db.run(
    `INSERT INTO memory_entries (id, project_id, kind, text, state, pinned, source, created_at,
       created_by, decided_at, decided_by)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    id,
    projectId,
    fields.kind,
    fields.text,
    fields.state,
    fields.source,
    now,
    fields.by,
    decided ? now : null,
    decided ? fields.by : null
  )
  return getMemory(db, id)
}

/** A person's own entry, active at once. */
export function addMemory(
  db: DirectorDb,
  projectRef: string,
  kind: unknown,
  text: unknown,
  by: string
): MemoryEntry {
  const project = findProject(db, projectRef)
  return insert(db, project.id, {
    kind: kindOf(kind),
    text: textOf(text),
    state: 'active',
    source: 'person',
    by
  })
}

/**
 * An entry a mission suggests. It waits for a person: text from an agent's output never reaches
 * another agent's prompt unless someone read it first. Repeats of a live entry are skipped.
 */
export function proposeMemory(
  db: DirectorDb,
  projectId: string,
  kind: MemoryKind,
  text: string,
  missionId: string
): MemoryEntry | null {
  const clean = textOf(text.slice(0, MAX_TEXT))
  const same = db.get(
    `SELECT id FROM memory_entries WHERE project_id = ? AND text = ? AND state != 'forgotten'`,
    projectId,
    clean
  )
  if (same) {
    return null
  }
  const entry = insert(db, projectId, {
    kind,
    text: clean,
    state: 'proposed',
    source: `mission:${missionId}`,
    by: 'director'
  })
  db.run(
    `DELETE FROM memory_entries WHERE project_id = ? AND state = 'proposed' AND id NOT IN (
       SELECT id FROM memory_entries WHERE project_id = ? AND state = 'proposed'
       ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
    projectId,
    projectId,
    MAX_PROPOSED
  )
  return entry
}

function decide(db: DirectorDb, id: string, set: string, by: string, ...values: unknown[]) {
  db.run(
    `UPDATE memory_entries SET ${set}, decided_at = ?, decided_by = ? WHERE id = ?`,
    ...(values as string[]),
    db.now(),
    by,
    id
  )
  return getMemory(db, id)
}

export function acceptMemory(db: DirectorDb, id: string, by: string): MemoryEntry {
  if (getMemory(db, id).state !== 'proposed') {
    throw invalid(`Memory entry ${id} is not waiting to be accepted.`)
  }
  return decide(db, id, `state = 'active'`, by)
}

export function pinMemory(db: DirectorDb, id: string, pinned: boolean, by: string): MemoryEntry {
  if (getMemory(db, id).state !== 'active') {
    throw invalid(`Only active memory entries can be pinned; ${id} is not active.`)
  }
  return decide(db, id, `pinned = ${pinned ? 1 : 0}`, by)
}

export function forgetMemory(db: DirectorDb, id: string, by: string): MemoryEntry {
  if (getMemory(db, id).state === 'forgotten') {
    return getMemory(db, id)
  }
  return decide(db, id, `state = 'forgotten', pinned = 0`, by)
}

/** Folds several active entries of one project into a single new one, written by a person. */
export function compactMemory(
  db: DirectorDb,
  ids: readonly string[],
  text: unknown,
  by: string
): MemoryEntry {
  const unique = [...new Set(ids)]
  if (unique.length < 2 || unique.length > 50) {
    throw invalid('Compact 2 to 50 entries at a time.')
  }
  const entries = unique.map((id) => getMemory(db, id))
  const projectId = entries[0]?.projectId ?? ''
  if (entries.some((entry) => entry.projectId !== projectId || entry.state !== 'active')) {
    throw invalid('Compact only active entries of one project.')
  }
  const kinds = new Set(entries.map((entry) => entry.kind))
  const merged = insert(db, projectId, {
    kind: kinds.size === 1 ? (entries[0]?.kind ?? 'fact') : 'fact',
    text: textOf(text),
    state: 'active',
    source: 'person',
    by
  })
  for (const entry of entries) {
    decide(db, entry.id, `state = 'forgotten', pinned = 0, replaced_by = ?`, by, merged.id)
  }
  return merged
}
