import type { AttemptState, MissionState, TaskState } from './contract.js'
import { DirectorError } from './errors.js'

const MISSION: Record<MissionState, readonly MissionState[]> = {
  queued: ['running', 'paused', 'blocked', 'cancelled'],
  running: ['paused', 'blocked', 'verifying', 'failed', 'cancelled'],
  paused: ['queued', 'running', 'cancelled'],
  blocked: ['running', 'paused', 'failed', 'cancelled'],
  verifying: ['verified', 'failed', 'cancelled'],
  verified: [],
  failed: [],
  cancelled: []
}

const TASK: Record<TaskState, readonly TaskState[]> = {
  pending: ['running', 'blocked', 'cancelled'],
  running: ['candidate', 'pending', 'failed', 'cancelled'],
  candidate: ['verifying', 'cancelled'],
  verifying: ['passed', 'pending', 'failed', 'cancelled'],
  passed: [],
  failed: [],
  blocked: [],
  cancelled: []
}

const ATTEMPT: Record<AttemptState, readonly AttemptState[]> = {
  claimed: ['sending', 'cancelled'],
  sending: ['accepted', 'running', 'unknown', 'completed', 'failed', 'cancelled'],
  accepted: ['running', 'unknown', 'completed', 'failed', 'cancelled'],
  running: ['unknown', 'completed', 'failed', 'cancelled'],
  unknown: ['sending', 'accepted', 'running', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: []
}

export const isMissionTerminal = (state: MissionState): boolean => MISSION[state].length === 0
export const isTaskTerminal = (state: TaskState): boolean => TASK[state].length === 0
export const isAttemptTerminal = (state: AttemptState): boolean => ATTEMPT[state].length === 0

function check<S extends string>(
  table: Record<S, readonly S[]>,
  what: string,
  from: S,
  to: S
): void {
  if (!table[from].includes(to)) {
    throw new DirectorError('invalid_transition', `${what} cannot go from ${from} to ${to}.`)
  }
}

export const checkMission = (from: MissionState, to: MissionState, what = 'The mission') =>
  check(MISSION, what, from, to)
export const checkTask = (from: TaskState, to: TaskState, what = 'The task') =>
  check(TASK, what, from, to)
export const checkAttempt = (from: AttemptState, to: AttemptState, what = 'The attempt') =>
  check(ATTEMPT, what, from, to)
