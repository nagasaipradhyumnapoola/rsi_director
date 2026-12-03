import type { Attempt, BudgetLimits, BudgetStatus } from './contract.js'
import type { DirectorDb } from './db.js'
import { appendEvent } from './events.js'
import { getMission } from './records.js'

/**
 * Where a mission's money and turns stand. A turn is reserved, with its estimated cost, before it
 * is sent; when it ends the reservation becomes a charge: the provider's reported cost if it gave
 * one, otherwise the estimate. A running turn that reports more than its estimate holds the more.
 */
export function budgetStatus(db: DirectorDb, missionId: string): BudgetStatus {
  const mission = getMission(db, missionId)
  const row = db.get(
    `SELECT
       COALESCE(SUM(charged_turn), 0) AS turns_used,
       COALESCE(SUM(held), 0) AS held,
       COALESCE(SUM(charged_usd), 0) AS usd_spent,
       COALESCE(SUM(CASE WHEN held = 1
         THEN MAX(reserved_usd, COALESCE(reported_usd, 0)) ELSE 0 END), 0) AS usd_reserved,
       COALESCE(SUM(reported_usd), 0) AS usd_reported,
       COALESCE(SUM(CASE WHEN held = 0 AND charged_turn = 1 AND reported_usd IS NULL
         THEN 1 ELSE 0 END), 0) AS unreported
     FROM attempts WHERE mission_id = ?`,
    missionId
  )
  const end = mission.endedAt ? new Date(mission.endedAt) : db.clock.now()
  const minutesElapsed = mission.startedAt
    ? Math.max(0, (end.getTime() - new Date(mission.startedAt).getTime()) / 60_000)
    : 0
  return {
    limits: mission.budget,
    turnsUsed: Number(row?.turns_used ?? 0),
    turnsReserved: Number(row?.held ?? 0),
    usdSpent: round(Number(row?.usd_spent ?? 0)),
    usdReserved: round(Number(row?.usd_reserved ?? 0)),
    usdReported: round(Number(row?.usd_reported ?? 0)),
    unreportedAttempts: Number(row?.unreported ?? 0),
    minutesElapsed: Math.round(minutesElapsed * 10) / 10,
    activeWorkers: Number(row?.held ?? 0)
  }
}

/** Why one more turn may not start, or null when it may. */
export function budgetRoom(status: BudgetStatus): string | null {
  const { limits } = status
  if (status.turnsUsed + status.turnsReserved + 1 > limits.maxTurns) {
    return `turn limit reached (${status.turnsUsed + status.turnsReserved} of ${limits.maxTurns})`
  }
  if (status.usdSpent + status.usdReserved + limits.estimatedUsdPerTurn > limits.maxUsd + 1e-9) {
    return `spend limit reached ($${status.usdSpent.toFixed(2)} spent, $${status.usdReserved.toFixed(2)} reserved, of $${limits.maxUsd.toFixed(2)})`
  }
  if (status.minutesElapsed >= limits.maxMinutes) {
    return `time limit reached (${Math.floor(status.minutesElapsed)} of ${limits.maxMinutes} minutes)`
  }
  return null
}

/**
 * Turns a held reservation into a charge. `consumed` says whether the turn ran: a turn that was
 * never sent costs nothing; one that ran costs what was reported, or the estimate.
 */
export function settle(db: DirectorDb, attempt: Attempt, consumed: boolean): void {
  if (!attempt.held) {
    return
  }
  const charged = Math.max(0, attempt.reportedUsd ?? (consumed ? attempt.reservedUsd : 0))
  db.run(
    'UPDATE attempts SET held = 0, charged_turn = ?, charged_usd = ? WHERE id = ? AND held = 1',
    consumed ? 1 : 0,
    charged,
    attempt.id
  )
  appendEvent(db, {
    missionId: attempt.missionId,
    type: 'budget.settled',
    payload: {
      task: attempt.taskKey,
      attempt: attempt.number,
      turn: consumed,
      usd: charged,
      reported: attempt.reportedUsd !== null
    }
  })
}

const WIDER: (keyof BudgetLimits)[] = [
  'maxTurns',
  'maxUsd',
  'maxMinutes',
  'maxRetriesPerTask',
  'maxParallelWorkers'
]

/** True when the patch lets a mission spend more, run longer or run more at once. */
export function budgetWidens(current: BudgetLimits, patch: Partial<BudgetLimits>): boolean {
  if (WIDER.some((key) => patch[key] !== undefined && (patch[key] as number) > current[key])) {
    return true
  }
  // A lower estimate reserves less per turn, so more turns fit under the same cap.
  return (
    patch.estimatedUsdPerTurn !== undefined &&
    patch.estimatedUsdPerTurn < current.estimatedUsdPerTurn
  )
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/** Provider numbers are untrusted: anything not a finite count becomes zero. */
export function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
}

/**
 * A cost that is not a finite amount of zero or more is ignored, so the attempt is charged the
 * estimate instead: a bad report can never lower what the budget counts.
 */
export function reportedCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}
