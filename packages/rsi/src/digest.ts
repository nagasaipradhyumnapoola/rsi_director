import { createHash } from 'node:crypto'
import type { MissionDetail, MissionEvent, PolicyVersion } from '@director/core'
import { redactText } from '@director/verify'

const clip = (text: string, max: number) => {
  const flat = redactText(text.replace(/\s+/g, ' ').trim())
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * What the reasoner sees of a settled mission: its outcome, tasks, costs and the kinds of event
 * that happened, never file contents or raw logs. Secrets and the evaluator's sensitive fields are
 * redacted, and the whole is cut to `maxChars`.
 */
export function buildDigest(
  detail: MissionDetail,
  events: readonly MissionEvent[],
  policy: PolicyVersion,
  maxChars: number
): string {
  const { mission, tasks, budget, approvals } = detail
  const counts = new Map<string, number>()
  for (const event of events) {
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1)
  }
  const lines = [
    `Mission goal: ${clip(mission.goal, 600)}`,
    `Outcome: ${mission.state}${mission.stateReason ? ` (${clip(mission.stateReason, 400)})` : ''}`,
    `Provider: ${mission.provider}; policy ${policy.id}`,
    `Policy: ${JSON.stringify(policy.policy)}`,
    `Spent: $${budget.usdSpent.toFixed(4)} of $${budget.limits.maxUsd}; turns ${budget.turnsUsed} of ${budget.limits.maxTurns}`,
    `Approvals asked: ${approvals.length}`,
    `Events: ${[...counts].map(([type, n]) => `${type}×${n}`).join(', ') || 'none'}`,
    'Tasks:'
  ]
  for (const task of tasks) {
    lines.push(
      `- ${clip(task.title, 200)} [${task.state}]${task.stateReason ? ` ${clip(task.stateReason, 300)}` : ''}`
    )
    if (task.handoff) {
      lines.push(`  handoff: ${clip(task.handoff.summary, 400)}`)
      for (const left of task.handoff.unresolved.slice(0, 5)) {
        lines.push(`  left open: ${clip(left, 200)}`)
      }
    }
  }
  const text = lines.join('\n')
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text
}

/** The cache key: the same digest under the same policy is never sent twice. */
export const digestHash = (policyId: string, digest: string): string =>
  createHash('sha256').update(`${policyId}\n${digest}`).digest('hex')
