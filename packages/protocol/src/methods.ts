import type {
  Approval,
  BudgetLimits,
  Evaluator,
  EvaluatorConfig,
  MemoryEntry,
  MemoryKind,
  MemoryState,
  Mission,
  MissionDetail,
  MissionEvent,
  PolicyStats,
  PolicyVersion,
  Project,
  Proposal,
  ProposalState,
  ReasonerConfig,
  ReasonerRun,
  TaskSpec
} from '@director/core'

export const PROTOCOL_VERSION = 1

/** Who is on the other end of a connection. Only a person channel may take person-only actions. */
export type Channel = 'person' | 'terminal'

export type Hello = {
  /** From the service file, which only the user can read. */
  token: string
  client: 'cli' | 'desktop'
  protocol: number
  /** The per-launch secret the desktop handed the service over its stdin. */
  personSecret?: string
}

export type HelloResult = {
  version: string
  channel: Channel
  terminalApprovals: boolean
}

export type ServiceStatus = {
  version: string
  pid: number
  profile: string
  startedAt: string
  terminalApprovals: boolean
  /** The code the terminal needs next; only ever sent to the desktop. */
  terminalCode?: string
  providers: string[]
  activeMissions: number
}

/** A task as a client gives it: spec defaults to the title, the lists to empty. */
export type TaskInput = Pick<TaskSpec, 'key' | 'title'> &
  Partial<Pick<TaskSpec, 'spec' | 'dependsOn' | 'writeScope'>>

export type StartMission = {
  project: string
  goal: string
  /** Omitted: one task that carries the whole goal. */
  tasks?: TaskInput[]
  provider?: string
  providerOptions?: Record<string, unknown>
  outcomes?: string[]
  budget?: Partial<BudgetLimits>
  /** A policy version other than the active one; only a person may choose one. */
  policy?: string
}

type Ref = { mission: string }
/** From the terminal, a person-only action needs the code the desktop showed. */
type PersonCode = { code?: string }
type Empty = Record<string, never>

/** Every request the service answers, with what it takes and gives back. */
export type Methods = {
  hello: { params: Hello; result: HelloResult }
  'service.status': { params: Empty; result: ServiceStatus }
  'service.stop': { params: Empty; result: { stopping: true } }
  /** Turning them on returns the code the terminal must give with each person-only request. */
  'terminal.allow': {
    params: { allowed: boolean }
    result: { terminalApprovals: boolean; code?: string }
  }
  'project.add': { params: { path: string; name?: string }; result: Project }
  'project.list': { params: Empty; result: Project[] }
  'mission.start': { params: StartMission & PersonCode; result: Mission }
  'mission.list': { params: { limit?: number }; result: Mission[] }
  'mission.status': { params: Ref; result: MissionDetail }
  'mission.events': {
    params: Ref & { after?: number; limit?: number }
    result: MissionEvent[]
  }
  'mission.follow': {
    params: Ref & { after?: number }
    result: { sub: number; missionId: string }
  }
  'mission.unfollow': { params: { sub: number }; result: { sub: number } }
  'mission.pause': { params: Ref & { reason?: string }; result: Mission }
  'mission.resume': { params: Ref; result: Mission }
  'mission.cancel': { params: Ref & { reason?: string }; result: Mission }
  'budget.update': {
    params: Ref & PersonCode & { patch: Partial<BudgetLimits> }
    result: Mission
  }
  'approval.list': { params: Ref; result: Approval[] }
  'approval.get': { params: { id: string }; result: Approval }
  'approval.decide': {
    params: PersonCode & { id: string; decision: 'grant' | 'decline'; shownHash: string }
    result: Approval
  }
  'evaluator.get': { params: { project: string }; result: Evaluator | null }
  /** Only a person may change what decides whether work is accepted. */
  'evaluator.set': {
    params: PersonCode & { project: string; config: EvaluatorConfig }
    result: Evaluator
  }
  /** Drives the mission now, verifying candidates that were waiting for an evaluator. */
  'mission.verify': { params: Ref; result: Mission }
  /** Writes redacted evidence to a new folder; `out` must not exist yet. */
  'mission.export': { params: Ref & { out?: string }; result: ExportResult }
  'memory.list': { params: { project: string; states?: MemoryState[] }; result: MemoryEntry[] }
  'memory.pack': {
    params: { project: string; title: string; spec?: string; writeScope?: string[] }
    result: { id: string; text: string; entryIds: string[] } | null
  }
  'memory.add': {
    params: PersonCode & { project: string; kind: MemoryKind; text: string }
    result: MemoryEntry
  }
  'memory.accept': { params: PersonCode & { id: string }; result: MemoryEntry }
  'memory.pin': { params: PersonCode & { id: string; pinned: boolean }; result: MemoryEntry }
  'memory.forget': { params: PersonCode & { id: string }; result: MemoryEntry }
  'memory.compact': { params: PersonCode & { ids: string[]; text: string }; result: MemoryEntry }
  /** The reasoner's settings, today's spend and which keys are stored; never a key itself. */
  'reasoner.status': { params: Empty; result: ReasonerStatus }
  'reasoner.configure': { params: PersonCode & { config: unknown }; result: ReasonerConfig }
  /** Stores a key in the operating system's credential store. It is never sent back. */
  'reasoner.setKey': {
    params: PersonCode & { route: string; key: string }
    result: { stored: true }
  }
  'reasoner.clearKey': { params: PersonCode & { route: string }; result: { cleared: true } }
  /** Asks the reasoner about a settled mission now, within its limits. */
  'reasoner.review': { params: PersonCode & Ref; result: unknown }
  'reasoner.runs': { params: { limit?: number }; result: ReasonerRun[] }
  'proposal.list': { params: { state?: ProposalState }; result: Proposal[] }
  /** Makes a candidate policy from the proposal; nothing runs under it until a person says so. */
  'proposal.accept': { params: PersonCode & { id: string }; result: Proposal }
  'proposal.dismiss': { params: PersonCode & { id: string }; result: Proposal }
  'policy.list': { params: Empty; result: PolicyVersion[] }
  'policy.show': { params: { id: string }; result: PolicyVersion }
  'policy.candidate': {
    params: PersonCode & { parent?: string; patch: unknown; note: string }
    result: PolicyVersion
  }
  'policy.promote': { params: PersonCode & { id: string }; result: PolicyVersion }
  /** Promotes the active version's parent, or a named earlier version. */
  'policy.rollback': { params: PersonCode & { to?: string }; result: PolicyVersion }
  /** A dry run of a past mission's prompts and limits under another version. */
  'policy.replay': { params: Ref & { id: string }; result: unknown }
  'policy.stats': { params: Empty; result: PolicyStats[] }
}

export type ReasonerStatus = {
  config: ReasonerConfig
  spentTodayUsd: number
  /** For each API route, whether a key is stored. */
  keys: Record<string, boolean>
  activePolicy: string
  openProposals: number
}

export type ExportResult = { path: string; files: Array<{ name: string; sha256: string }> }

export type Method = keyof Methods
export const METHODS = [
  'hello',
  'service.status',
  'service.stop',
  'terminal.allow',
  'project.add',
  'project.list',
  'mission.start',
  'mission.list',
  'mission.status',
  'mission.events',
  'mission.follow',
  'mission.unfollow',
  'mission.pause',
  'mission.resume',
  'mission.cancel',
  'budget.update',
  'approval.list',
  'approval.get',
  'approval.decide',
  'evaluator.get',
  'evaluator.set',
  'mission.verify',
  'mission.export',
  'memory.list',
  'memory.pack',
  'memory.add',
  'memory.accept',
  'memory.pin',
  'memory.forget',
  'memory.compact',
  'reasoner.status',
  'reasoner.configure',
  'reasoner.setKey',
  'reasoner.clearKey',
  'reasoner.review',
  'reasoner.runs',
  'proposal.list',
  'proposal.accept',
  'proposal.dismiss',
  'policy.list',
  'policy.show',
  'policy.candidate',
  'policy.promote',
  'policy.rollback',
  'policy.replay',
  'policy.stats'
] as const satisfies readonly Method[]

/** Missions in these states have nothing more to do; a follow ends when one is reached. */
export const SETTLED_STATES = ['verified', 'failed', 'cancelled'] as const
