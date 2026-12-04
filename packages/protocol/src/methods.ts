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
  Project,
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
  'memory.compact'
] as const satisfies readonly Method[]

/** Missions in these states have nothing more to do; a follow ends when one is reached. */
export const SETTLED_STATES = ['verified', 'failed', 'cancelled'] as const
