import type { MissionEventView } from './api.js'

export const usd = (value: number): string => `$${value.toFixed(value < 1 ? 4 : 2)}`

/** A short local time, or the date too when it is not today. */
export function when(iso: string, now = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) {
    return iso
  }
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString()} ${time}`
}

const pick = (payload: Record<string, unknown>, key: string): string => {
  const value = payload[key]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** One line per event, from fields every event of that type carries. */
export function eventLine(event: MissionEventView): string {
  const p = event.payload
  const task = pick(p, 'task')
  switch (event.type) {
    case 'task.state':
      return `task ${task} ${pick(p, 'from')} -> ${pick(p, 'to')}`
    case 'mission.state':
      return `mission ${pick(p, 'from')} -> ${pick(p, 'to')}${p.reason ? `: ${pick(p, 'reason')}` : ''}`
    case 'verify.task_passed':
    case 'verify.task_failed': {
      const failures = Array.isArray(p.newFailures) ? p.newFailures.join(', ') : ''
      return `${event.type === 'verify.task_passed' ? 'passed' : 'failed'} ${task} (${pick(p, 'evaluator')})${failures ? `: ${failures}` : ''}`
    }
    case 'provider.progress':
      return `${task}: ${pick(p, 'text') || pick(p, 'message')}`.slice(0, 300)
    default:
      return [event.type, task].filter(Boolean).join(' ')
  }
}

/** A class name for a state, so the stylesheet can colour it. Unknown states get none. */
export function stateClass(state: string): string {
  const known: Record<string, string> = {
    verified: 'good',
    passed: 'good',
    granted: 'good',
    failed: 'bad',
    cancelled: 'muted',
    declined: 'bad',
    expired: 'muted',
    blocked: 'warn',
    paused: 'warn',
    pending: 'warn',
    running: 'busy',
    verifying: 'busy',
    queued: 'muted'
  }
  return known[state] ?? ''
}

/** Subject fields of an approval in a fixed order, so two people see them the same way. */
export const subjectLines = (subject: Record<string, string>): Array<[string, string]> =>
  Object.keys(subject)
    .toSorted()
    .map((key) => [key, subject[key] ?? ''])
