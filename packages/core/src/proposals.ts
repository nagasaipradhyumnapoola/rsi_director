import type { DirectorDb, Row } from './db.js'
import { DirectorError, invalid } from './errors.js'
import { activePolicy, createCandidate, validatePolicy, type Policy } from './policies.js'
import { newId } from './records.js'

export type ProposalState = 'open' | 'accepted' | 'dismissed'

/** A change to the policy the reasoner suggested. It is only text until a person accepts it. */
export type Proposal = {
  id: string
  runId: string
  missionId: string
  summary: string
  rationale: string
  patch: Partial<Policy>
  state: ProposalState
  createdAt: string
  decidedAt: string | null
  decidedBy: string | null
  /** The candidate made when it was accepted. */
  policyVersion: string | null
}

export const MAX_OPEN_PROPOSALS = 30

function proposalFrom(row: Row): Proposal {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    missionId: String(row.mission_id),
    summary: String(row.summary),
    rationale: String(row.rationale),
    patch: JSON.parse(String(row.patch)) as Partial<Policy>,
    state: String(row.state) as ProposalState,
    createdAt: String(row.created_at),
    decidedAt: row.decided_at === null ? null : String(row.decided_at),
    decidedBy: row.decided_by === null ? null : String(row.decided_by),
    policyVersion: row.policy_version === null ? null : String(row.policy_version)
  }
}

/**
 * Checks a patch the way a candidate would: applied to the active policy it must still be a valid
 * policy. So a proposal that would widen a budget is refused before anyone sees it.
 */
function checkPatch(db: DirectorDb, patch: unknown): Partial<Policy> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalid('A proposal patch is an object.')
  }
  const changes = patch as Partial<Policy>
  const allowed = ['notes', 'budget', 'packChars']
  const unknown = Object.keys(changes).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    throw invalid(`A proposal may change only ${allowed.join(', ')}; not ${unknown.join(', ')}.`)
  }
  const base = activePolicy(db).policy
  validatePolicy({ ...base, ...changes, budget: { ...base.budget, ...changes.budget } })
  return changes
}

function proposalText(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid(`A proposal needs a ${name}.`)
  }
  return value.trim().slice(0, max)
}

export function addProposal(
  db: DirectorDb,
  runId: string,
  missionId: string,
  input: { summary: unknown; rationale: unknown; patch: unknown }
): Proposal {
  const open = Number(db.get(`SELECT COUNT(*) AS n FROM proposals WHERE state = 'open'`)?.n ?? 0)
  if (open >= MAX_OPEN_PROPOSALS) {
    throw new DirectorError('conflict', 'Too many open proposals; decide some first.')
  }
  const patch = checkPatch(db, input.patch)
  const id = newId('prp')
  db.run(
    `INSERT INTO proposals (id, run_id, mission_id, summary, rationale, patch, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    id,
    runId,
    missionId,
    proposalText(input.summary, 'summary', 300),
    proposalText(input.rationale, 'rationale', 2_000),
    JSON.stringify(patch),
    db.now()
  )
  return getProposal(db, id)
}

export function getProposal(db: DirectorDb, id: string): Proposal {
  const row = db.get('SELECT * FROM proposals WHERE id = ?', id)
  if (!row) {
    throw new DirectorError('not_found', `No proposal ${id}.`)
  }
  return proposalFrom(row)
}

export function listProposals(db: DirectorDb, state?: ProposalState): Proposal[] {
  const rows = state
    ? db.all('SELECT * FROM proposals WHERE state = ? ORDER BY created_at DESC, rowid DESC', state)
    : db.all('SELECT * FROM proposals ORDER BY created_at DESC, rowid DESC LIMIT 200')
  return rows.map(proposalFrom)
}

function openProposal(db: DirectorDb, id: string): Proposal {
  const proposal = getProposal(db, id)
  if (proposal.state !== 'open') {
    throw new DirectorError('conflict', `Proposal ${id} is already ${proposal.state}.`)
  }
  return proposal
}

/** Turns a proposal into a candidate built on the active policy. Nothing runs under it yet. */
export function acceptProposal(db: DirectorDb, id: string, by: string): Proposal {
  const proposal = openProposal(db, id)
  const candidate = createCandidate(
    db,
    activePolicy(db).id,
    proposal.patch,
    `From proposal ${id}: ${proposal.summary}`,
    by
  )
  db.run(
    `UPDATE proposals SET state = 'accepted', decided_at = ?, decided_by = ?, policy_version = ?
     WHERE id = ?`,
    db.now(),
    by,
    candidate.id,
    id
  )
  return getProposal(db, id)
}

export function dismissProposal(db: DirectorDb, id: string, by: string): Proposal {
  openProposal(db, id)
  db.run(
    `UPDATE proposals SET state = 'dismissed', decided_at = ?, decided_by = ? WHERE id = ?`,
    db.now(),
    by,
    id
  )
  return getProposal(db, id)
}

export type PolicyStats = {
  policyVersion: string
  missions: number
  verified: number
  failed: number
  cancelled: number
  /** Dollars charged across the version's finished missions. */
  usd: number
  turns: number
}

/** How missions went under each policy version, so a person can compare a candidate with its parent. */
export function policyStats(db: DirectorDb): PolicyStats[] {
  return db
    .all(
      `SELECT m.policy_version AS v,
         COUNT(DISTINCT m.id) AS missions,
         COUNT(DISTINCT CASE WHEN m.state = 'verified' THEN m.id END) AS verified,
         COUNT(DISTINCT CASE WHEN m.state = 'failed' THEN m.id END) AS failed,
         COUNT(DISTINCT CASE WHEN m.state = 'cancelled' THEN m.id END) AS cancelled,
         COALESCE(SUM(a.charged_usd), 0) AS usd,
         COALESCE(SUM(a.charged_turn), 0) AS turns
       FROM missions m LEFT JOIN attempts a ON a.mission_id = m.id
       GROUP BY m.policy_version ORDER BY m.policy_version`
    )
    .map((row) => ({
      policyVersion: String(row.v),
      missions: Number(row.missions),
      verified: Number(row.verified),
      failed: Number(row.failed),
      cancelled: Number(row.cancelled),
      usd: Math.round(Number(row.usd) * 10_000) / 10_000,
      turns: Number(row.turns)
    }))
}
