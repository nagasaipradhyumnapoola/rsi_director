/** Everything Director records, as the engine hands it out. */

export const MISSION_STATES = [
  'queued',
  'running',
  'paused',
  'blocked',
  'verifying',
  'verified',
  'failed',
  'cancelled'
] as const
export type MissionState = (typeof MISSION_STATES)[number]

export const TASK_STATES = [
  'pending',
  'running',
  'candidate',
  'verifying',
  'passed',
  'failed',
  'blocked',
  'cancelled'
] as const
export type TaskState = (typeof TASK_STATES)[number]

/**
 * claimed: reserved, not yet sent. sending: handed to the provider, reply not yet recorded.
 * unknown: the provider could not say whether it has the request; nothing is resent until it can.
 */
export const ATTEMPT_STATES = [
  'claimed',
  'sending',
  'accepted',
  'running',
  'unknown',
  'completed',
  'failed',
  'cancelled'
] as const
export type AttemptState = (typeof ATTEMPT_STATES)[number]

export type BudgetLimits = {
  maxTurns: number
  maxUsd: number
  maxMinutes: number
  /** Further attempts a task gets after its first. */
  maxRetriesPerTask: number
  maxParallelWorkers: number
  /** Held for each turn before it starts, and charged when a provider reports no cost. */
  estimatedUsdPerTurn: number
}

export const DEFAULT_BUDGET: BudgetLimits = {
  maxTurns: 20,
  maxUsd: 5,
  maxMinutes: 60,
  maxRetriesPerTask: 2,
  maxParallelWorkers: 2,
  estimatedUsdPerTurn: 0.25
}

export type TaskSpec = {
  key: string
  title: string
  spec: string
  dependsOn: string[]
  /** Paths the task expects to change; tasks with overlapping scopes never run at once. */
  writeScope: string[]
}

/** What a worker says it left behind. Claims only: verification decides what is true. */
export type Handoff = {
  summary: string
  candidateVersion: string | null
  changedPaths: string[]
  checksRun: string[]
  unresolved: string[]
}

export type Project = { id: string; name: string; repoRoot: string; createdAt: string }

export type Mission = {
  id: string
  projectId: string
  goal: string
  outcomes: string[]
  provider: string
  /** Settings only the mission's provider reads, such as a model name. */
  providerOptions: Record<string, unknown>
  policyVersion: string
  state: MissionState
  stateReason: string | null
  startCommit: string | null
  budget: BudgetLimits
  /** Bumped on every change, so a view can tell cheaply that something moved. */
  revision: number
  createdAt: string
  updatedAt: string
  startedAt: string | null
  endedAt: string | null
}

export type Task = TaskSpec & {
  id: string
  missionId: string
  state: TaskState
  stateReason: string | null
  handoff: Handoff | null
  position: number
}

export type Attempt = {
  id: string
  missionId: string
  taskId: string
  taskKey: string
  number: number
  operationId: string
  provider: string
  state: AttemptState
  sendCount: number
  receipt: Record<string, unknown> | null
  /** True while the attempt's turn and estimated cost are reserved against the budget. */
  held: boolean
  reservedUsd: number
  reportedUsd: number | null
  chargedUsd: number | null
  chargedTurn: boolean
  inputTokens: number
  outputTokens: number
  createdAt: string
  endedAt: string | null
  endReason: string | null
}

export type MissionEvent = {
  missionId: string
  seq: number
  type: string
  source: string
  payload: Record<string, unknown>
  at: string
}

export type BudgetStatus = {
  limits: BudgetLimits
  turnsUsed: number
  turnsReserved: number
  usdSpent: number
  usdReserved: number
  /** Cost providers reported themselves; the rest of usdSpent is Director's estimate. */
  usdReported: number
  /** Finished attempts whose provider reported no cost. */
  unreportedAttempts: number
  minutesElapsed: number
  activeWorkers: number
}

export type Verdict = {
  passed: boolean
  newFailures: string[]
  baselineFailures: string[]
  checksRun: string[]
  evaluator: string
  candidateVersion: string | null
  /** Changes to protected paths, undone before the checks ran. */
  ignoredEdits?: string[]
  /** Each check's outcome, with the end of its output, already redacted. */
  results?: CheckResult[]
}

export type CheckResult = {
  name: string
  passed: boolean
  /** False when it failed at the start too and is not required, so it does not block. */
  counted: boolean
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  outputTail: string
}

export const APPROVAL_ACTIONS = [
  'push',
  'pull_request',
  'external_write',
  'primary_checkout'
] as const
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number]
export type ApprovalState = 'pending' | 'granted' | 'declined' | 'consumed' | 'expired'

export type Approval = {
  id: string
  missionId: string
  action: ApprovalAction
  /** Exactly what is approved: repository, commit, target. Hashed into subjectHash. */
  subject: Record<string, string>
  subjectHash: string
  state: ApprovalState
  requestedAt: string
  expiresAt: string
  decidedAt: string | null
  decidedBy: string | null
}

export type MissionDetail = {
  mission: Mission
  tasks: Task[]
  attempts: Attempt[]
  budget: BudgetStatus
  approvals: Approval[]
}
