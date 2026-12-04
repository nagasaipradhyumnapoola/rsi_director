import type { DirectorDb } from './db.js'
import {
  activePolicy,
  createCandidate,
  getPolicy,
  listPolicies,
  promotePolicy,
  type PolicyVersion
} from './policies.js'
import {
  acceptProposal,
  addProposal,
  dismissProposal,
  getProposal,
  listProposals,
  policyStats,
  type PolicyStats,
  type Proposal,
  type ProposalState
} from './proposals.js'
import {
  beginReasonerRun,
  finishReasonerRun,
  getReasonerConfig,
  listReasonerRuns,
  setReasonerConfig,
  spentToday,
  type ReasonerConfig,
  type ReasonerRun
} from './reasoner.js'

/**
 * The self-improvement ledger: policy versions, the reasoner's settings and runs, and its
 * proposals. Every change is one transaction. Methods marked person-only are checked by the caller.
 */
export class ImprovementLedger {
  constructor(private readonly db: DirectorDb) {}

  activePolicy(): PolicyVersion {
    return this.db.tx(() => activePolicy(this.db))
  }
  getPolicy(id: string): PolicyVersion {
    return this.db.tx(() => getPolicy(this.db, id))
  }
  listPolicies(): PolicyVersion[] {
    return this.db.tx(() => listPolicies(this.db))
  }
  /** Person-only. */
  createCandidate(parentId: string, patch: unknown, note: string, by: string): PolicyVersion {
    return this.db.tx(() => createCandidate(this.db, parentId, patch, note, by))
  }
  /** Person-only. Promoting a retired version is a rollback. */
  promote(id: string, by: string): PolicyVersion {
    return this.db.tx(() => promotePolicy(this.db, id, by))
  }
  stats(): PolicyStats[] {
    return policyStats(this.db)
  }

  reasonerConfig(): ReasonerConfig {
    return getReasonerConfig(this.db)
  }
  /** Person-only. */
  configureReasoner(value: unknown, by: string): ReasonerConfig {
    return this.db.tx(() => setReasonerConfig(this.db, value, by))
  }
  spentToday(): number {
    return spentToday(this.db)
  }
  beginRun(missionId: string, digestHash: string, config: ReasonerConfig) {
    return this.db.tx(() => beginReasonerRun(this.db, missionId, digestHash, config))
  }
  finishRun(
    id: string,
    outcome: { inputTokens: number; outputTokens: number; usd: number | null; error?: string }
  ): ReasonerRun {
    return this.db.tx(() => finishReasonerRun(this.db, id, outcome))
  }
  listRuns(limit?: number): ReasonerRun[] {
    return listReasonerRuns(this.db, limit)
  }

  addProposal(
    runId: string,
    missionId: string,
    input: { summary: unknown; rationale: unknown; patch: unknown }
  ): Proposal {
    return this.db.tx(() => addProposal(this.db, runId, missionId, input))
  }
  getProposal(id: string): Proposal {
    return getProposal(this.db, id)
  }
  listProposals(state?: ProposalState): Proposal[] {
    return listProposals(this.db, state)
  }
  /** Person-only: makes a candidate, which runs nothing until promoted or tried. */
  acceptProposal(id: string, by: string): Proposal {
    return this.db.tx(() => acceptProposal(this.db, id, by))
  }
  /** Person-only. */
  dismissProposal(id: string, by: string): Proposal {
    return this.db.tx(() => dismissProposal(this.db, id, by))
  }
}
