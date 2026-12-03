import { createHash, randomInt, timingSafeEqual } from 'node:crypto'

/**
 * Whether the terminal may take person-only actions, and the code that proves a person is there.
 * Workers run as the same user and could read the service token, but the code is only ever shown
 * in the desktop, so a terminal request without it is not taken as a person's.
 */
export type TerminalApprovals = { on: boolean; code: string | null; failures: number }

/** Wrong codes allowed before the terminal loses person rights until the desktop grants them again. */
export const MAX_CODE_FAILURES = 5

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'

export const terminalApprovalsOff = (): TerminalApprovals => ({
  on: false,
  code: null,
  failures: 0
})

const freshCode = (): string =>
  Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

export function turnOn(state: TerminalApprovals): string {
  state.on = true
  state.failures = 0
  state.code = freshCode()
  return state.code
}

export function turnOff(state: TerminalApprovals): void {
  Object.assign(state, terminalApprovalsOff())
}

const digest = (value: string): Buffer =>
  createHash('sha256').update(value.trim().toUpperCase()).digest()

/**
 * True when the terminal holds the current code. A code works once: a match replaces it, so a
 * code read off a screen or a process list cannot be replayed. Too many wrong codes switch the
 * terminal off.
 */
export function codeMatches(state: TerminalApprovals, given: string | undefined): boolean {
  if (!state.on || state.code === null || given === undefined) {
    return false
  }
  if (timingSafeEqual(digest(given), digest(state.code))) {
    state.code = freshCode()
    return true
  }
  state.failures += 1
  if (state.failures >= MAX_CODE_FAILURES) {
    turnOff(state)
  }
  return false
}
