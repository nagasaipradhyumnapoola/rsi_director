import { createHash } from 'node:crypto'
import { APPROVAL_ACTIONS, type Approval, type ApprovalAction } from './contract.js'
import type { DirectorDb } from './db.js'
import { DirectorError, invalid, notFound } from './errors.js'
import { appendEvent } from './events.js'
import { approvalFrom, getMission, newId } from './records.js'

const DEFAULT_TTL_MS = 24 * 60 * 60_000

/** A stable hash of exactly what is approved; key order does not matter. */
export function subjectHash(action: ApprovalAction, subject: Record<string, string>): string {
  const sorted = Object.keys(subject)
    .toSorted()
    .map((key) => [key, subject[key]])
  return createHash('sha256')
    .update(JSON.stringify([action, sorted]))
    .digest('hex')
}

function validateSubject(action: string, subject: Record<string, string>): void {
  if (!(APPROVAL_ACTIONS as readonly string[]).includes(action)) {
    throw invalid(`Unknown approval action ${action}.`)
  }
  const entries = Object.entries(subject)
  if (entries.length === 0 || entries.length > 20) {
    throw invalid('An approval names 1 to 20 subject fields.')
  }
  for (const [key, value] of entries) {
    if (typeof value !== 'string' || !value.trim() || value.length > 2_000) {
      throw invalid(`Approval field ${key} must be non-empty text of at most 2000 characters.`)
    }
  }
}

/** Asks for an approval, or returns the identical one already waiting. */
export function requestApproval(
  db: DirectorDb,
  missionId: string,
  action: ApprovalAction,
  subject: Record<string, string>,
  ttlMs = DEFAULT_TTL_MS
): Approval {
  validateSubject(action, subject)
  return db.tx(() => {
    getMission(db, missionId)
    const hash = subjectHash(action, subject)
    const waiting = db.get(
      "SELECT * FROM approvals WHERE mission_id = ? AND subject_hash = ? AND state = 'pending'",
      missionId,
      hash
    )
    if (waiting && approvalFrom(waiting).expiresAt > db.now()) {
      return approvalFrom(waiting)
    }
    const now = db.clock.now()
    const id = newId('apr')
    db.run(
      `INSERT INTO approvals (id, mission_id, action, subject, subject_hash, state, requested_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
      id,
      missionId,
      action,
      JSON.stringify(subject),
      hash,
      now.toISOString(),
      new Date(now.getTime() + ttlMs).toISOString()
    )
    appendEvent(db, { missionId, type: 'approval.requested', payload: { id, action, subject } })
    return getApproval(db, id)
  })
}

export function getApproval(db: DirectorDb, id: string): Approval {
  const row = db.get('SELECT * FROM approvals WHERE id = ?', id)
  if (!row) {
    throw notFound(`No approval ${id}.`)
  }
  return approvalFrom(row)
}

export function listApprovals(db: DirectorDb, missionId: string): Approval[] {
  return db
    .all('SELECT * FROM approvals WHERE mission_id = ? ORDER BY requested_at', missionId)
    .map(approvalFrom)
}

/**
 * Marks every due approval of a mission expired, in its own transaction, so the record stays
 * even when the request that noticed it is then refused.
 */
function expireDue(db: DirectorDb, missionId: string): void {
  db.tx(() => {
    const due = db.all(
      "SELECT * FROM approvals WHERE mission_id = ? AND state IN ('pending', 'granted') AND expires_at <= ?",
      missionId,
      db.now()
    )
    for (const approval of due.map(approvalFrom)) {
      db.run("UPDATE approvals SET state = 'expired' WHERE id = ?", approval.id)
      appendEvent(db, { missionId, type: 'approval.expired', payload: { id: approval.id } })
    }
  })
}

/**
 * Grants or declines. The caller passes the hash of the subject it showed the person, so a
 * decision always applies to exactly what was seen: if the request changed since, it is refused.
 */
export function decideApproval(
  db: DirectorDb,
  id: string,
  decision: 'grant' | 'decline',
  shownHash: string,
  by: string
): Approval {
  expireDue(db, getApproval(db, id).missionId)
  return db.tx(() => {
    const approval = getApproval(db, id)
    if (approval.state === 'expired') {
      throw new DirectorError('conflict', `Approval ${id} expired before it was decided.`)
    }
    if (approval.state !== 'pending') {
      throw new DirectorError('invalid_transition', `Approval ${id} is already ${approval.state}.`)
    }
    if (approval.subjectHash !== shownHash) {
      throw new DirectorError('conflict', `Approval ${id} is not what was shown. Review it again.`)
    }
    const state = decision === 'grant' ? 'granted' : 'declined'
    db.run(
      'UPDATE approvals SET state = ?, decided_at = ?, decided_by = ? WHERE id = ?',
      state,
      db.now(),
      by,
      id
    )
    appendEvent(db, {
      missionId: approval.missionId,
      type: `approval.${state}`,
      payload: { id, by }
    })
    return getApproval(db, id)
  })
}

/**
 * Uses up a granted approval for exactly this action and subject, once. Throws when there is
 * none: the external write it guards must not happen.
 */
export function consumeApproval(
  db: DirectorDb,
  missionId: string,
  action: ApprovalAction,
  subject: Record<string, string>
): Approval {
  expireDue(db, missionId)
  return db.tx(() => {
    const hash = subjectHash(action, subject)
    const rows = db.all(
      "SELECT * FROM approvals WHERE mission_id = ? AND subject_hash = ? AND state = 'granted'",
      missionId,
      hash
    )
    const live = rows.map(approvalFrom)[0]
    if (!live) {
      throw new DirectorError(
        'approval_required',
        `No granted approval to ${action.replace('_', ' ')} ${Object.values(subject).join(' ')}. Request one and have a person approve it.`
      )
    }
    db.run("UPDATE approvals SET state = 'consumed' WHERE id = ?", live.id)
    appendEvent(db, { missionId, type: 'approval.consumed', payload: { id: live.id, action } })
    return getApproval(db, live.id)
  })
}
