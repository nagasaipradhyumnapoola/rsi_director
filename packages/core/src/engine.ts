import type {
  Approval,
  ApprovalAction,
  BudgetLimits,
  BudgetStatus,
  Mission,
  MissionDetail,
  MissionEvent,
  Project,
  Task,
  Verdict
} from './contract.js'
import type { DirectorDb } from './db.js'
import type {
  ClaimResult,
  DispatchReceipt,
  ProviderEvent,
  QueryResult,
  ReconcileAction,
  SendTicket
} from './dispatch-contract.js'
import {
  consumeApproval,
  decideApproval,
  getApproval,
  listApprovals,
  requestApproval
} from './approvals.js'
import { budgetStatus } from './budget.js'
import {
  cancelMission,
  pauseMission,
  resumeMission,
  updateBudget,
  type CancelResult
} from './control.js'
import {
  beginSend,
  claimNext,
  dispatchesToReconcile,
  ingestEvent,
  reconcile,
  recordReceipt,
  unsentDispatches
} from './dispatch.js'
import {
  getBaseline,
  getEvaluator,
  recordBaseline,
  setEvaluator,
  type Evaluator
} from './evaluators.js'
import { countEvents, listEvents } from './events.js'
import { ImprovementLedger } from './improvement.js'
import {
  acceptMemory,
  addMemory,
  compactMemory,
  forgetMemory,
  getMemory,
  listMemory,
  pinMemory,
  proposeMemory,
  type MemoryEntry,
  type MemoryKind,
  type MemoryState
} from './memory.js'
import { createMission, listMissions, resolveMission, type NewMission } from './missions.js'
import {
  beginTaskVerification,
  recordManualVerdict,
  recordMissionVerdict,
  recordTaskVerdict
} from './progress.js'
import { findProject, listProjects, registerProject } from './projects.js'
import { getMission, listAttempts, listTasks } from './records.js'
import type { Attempt } from './contract.js'

/**
 * The one way to read and change Director's state. Every change is a single transaction, and
 * nothing here waits on a network or a process: the service drives providers around it.
 */
export class DirectorEngine {
  /** Policy versions, the reasoner and its proposals. */
  readonly improvement: ImprovementLedger

  constructor(readonly db: DirectorDb) {
    this.improvement = new ImprovementLedger(db)
  }

  registerProject(repoRoot: string, name?: string): Project {
    return this.db.tx(() => registerProject(this.db, repoRoot, name))
  }
  listProjects(): Project[] {
    return listProjects(this.db)
  }
  findProject(ref: string): Project {
    return findProject(this.db, ref)
  }

  createMission(input: NewMission): Mission {
    return createMission(this.db, input)
  }
  listMissions(limit?: number): Mission[] {
    return listMissions(this.db, limit)
  }
  /** An ID or a unique prefix of one. */
  resolveMission(ref: string): Mission {
    return resolveMission(this.db, ref)
  }
  getMission(id: string): Mission {
    return getMission(this.db, id)
  }
  listTasks(missionId: string): Task[] {
    return listTasks(this.db, missionId)
  }
  missionDetail(id: string): MissionDetail {
    return {
      mission: getMission(this.db, id),
      tasks: listTasks(this.db, id),
      attempts: listAttempts(this.db, id),
      budget: budgetStatus(this.db, id),
      approvals: listApprovals(this.db, id)
    }
  }
  budgetStatus(missionId: string): BudgetStatus {
    return budgetStatus(this.db, missionId)
  }
  events(missionId: string, after = 0, limit = 500): MissionEvent[] {
    getMission(this.db, missionId)
    return listEvents(this.db, missionId, after, limit)
  }
  countEvents(missionId: string, type: string): number {
    return countEvents(this.db, missionId, type)
  }

  getEvaluator(projectRef: string): Evaluator | null {
    return getEvaluator(this.db, projectRef)
  }
  /** Only for a person: the caller checks that before calling. */
  setEvaluator(projectRef: string, config: unknown, updatedBy: string): Evaluator {
    return this.db.tx(() => setEvaluator(this.db, projectRef, config, updatedBy))
  }
  getBaseline(missionId: string): Record<string, boolean> | null {
    return getBaseline(this.db, missionId)
  }
  recordBaseline(missionId: string, results: Record<string, boolean>): void {
    this.db.tx(() => recordBaseline(this.db, missionId, results))
  }

  listMemory(projectRef: string, states?: readonly MemoryState[]): MemoryEntry[] {
    return listMemory(this.db, projectRef, states)
  }
  getMemory(id: string): MemoryEntry {
    return getMemory(this.db, id)
  }
  proposeMemory(projectId: string, kind: MemoryKind, text: string, missionId: string) {
    return this.db.tx(() => proposeMemory(this.db, projectId, kind, text, missionId))
  }
  // Every change below is only for a person: the caller checks that before calling.
  addMemory(projectRef: string, kind: unknown, text: unknown, by: string): MemoryEntry {
    return this.db.tx(() => addMemory(this.db, projectRef, kind, text, by))
  }
  acceptMemory(id: string, by: string): MemoryEntry {
    return this.db.tx(() => acceptMemory(this.db, id, by))
  }
  pinMemory(id: string, pinned: boolean, by: string): MemoryEntry {
    return this.db.tx(() => pinMemory(this.db, id, pinned, by))
  }
  forgetMemory(id: string, by: string): MemoryEntry {
    return this.db.tx(() => forgetMemory(this.db, id, by))
  }
  compactMemory(ids: readonly string[], text: unknown, by: string): MemoryEntry {
    return this.db.tx(() => compactMemory(this.db, ids, text, by))
  }

  claimNext(missionId: string, packs?: Record<string, { id: string; text: string }>): ClaimResult {
    return claimNext(this.db, missionId, packs)
  }
  beginSend(operationId: string, verifiedNotFound = false): SendTicket {
    return beginSend(this.db, operationId, verifiedNotFound)
  }
  recordReceipt(operationId: string, receipt: DispatchReceipt): void {
    recordReceipt(this.db, operationId, receipt)
  }
  ingestEvent(event: ProviderEvent): boolean {
    return ingestEvent(this.db, event)
  }
  reconcile(operationId: string, result: QueryResult): ReconcileAction {
    return reconcile(this.db, operationId, result)
  }
  dispatchesToReconcile(): Attempt[] {
    return dispatchesToReconcile(this.db)
  }
  unsentDispatches(missionId: string): Attempt[] {
    return unsentDispatches(this.db, missionId)
  }

  beginTaskVerification(taskId: string): Task {
    return beginTaskVerification(this.db, taskId)
  }
  recordTaskVerdict(taskId: string, verdict: Verdict): Task {
    return recordTaskVerdict(this.db, taskId, verdict)
  }
  recordMissionVerdict(missionId: string, verdict: Verdict): void {
    recordMissionVerdict(this.db, missionId, verdict)
  }
  recordManualVerdict(missionId: string, verdict: Verdict): void {
    recordManualVerdict(this.db, missionId, verdict)
  }

  pause(missionId: string, reason: string | null = null): Mission {
    return pauseMission(this.db, missionId, reason)
  }
  resume(missionId: string): Mission {
    return resumeMission(this.db, missionId)
  }
  cancel(missionId: string, reason: string | null = null): CancelResult {
    return cancelMission(this.db, missionId, reason)
  }
  /** `allowWiden` is true only when a person asked; the check runs inside the write. */
  updateBudget(missionId: string, patch: Partial<BudgetLimits>, allowWiden: boolean): Mission {
    return updateBudget(this.db, missionId, patch, allowWiden)
  }

  requestApproval(
    missionId: string,
    action: ApprovalAction,
    subject: Record<string, string>,
    ttlMs?: number
  ): Approval {
    return requestApproval(this.db, missionId, action, subject, ttlMs)
  }
  getApproval(id: string): Approval {
    return getApproval(this.db, id)
  }
  decideApproval(
    id: string,
    decision: 'grant' | 'decline',
    shownHash: string,
    by: string
  ): Approval {
    return decideApproval(this.db, id, decision, shownHash, by)
  }
  consumeApproval(
    missionId: string,
    action: ApprovalAction,
    subject: Record<string, string>
  ): Approval {
    return consumeApproval(this.db, missionId, action, subject)
  }
}
