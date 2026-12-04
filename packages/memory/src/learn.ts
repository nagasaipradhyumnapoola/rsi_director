import type { MemoryKind, MissionDetail } from '@director/core'
import { redactText } from '@director/verify'

export type Suggestion = { kind: MemoryKind; text: string }

const MAX = 600

const clip = (text: string): string => {
  const flat = redactText(text.replace(/\s+/g, ' ').trim())
  return flat.length > MAX ? `${flat.slice(0, MAX - 1)}…` : flat
}

/**
 * What a settled mission suggests remembering. These are only proposals: they come from agents'
 * own words, so a person reads them before any reaches another prompt. Secrets are redacted.
 */
export function suggestionsFrom(detail: MissionDetail): Suggestion[] {
  const { mission, tasks } = detail
  const out: Suggestion[] = []
  if (mission.state === 'verified') {
    for (const task of tasks) {
      const summary = task.handoff?.summary.trim()
      if (summary) {
        out.push({ kind: 'outcome', text: clip(`${task.title}: ${summary}`) })
      }
      for (const left of task.handoff?.unresolved ?? []) {
        out.push({ kind: 'pitfall', text: clip(`Left open in "${task.title}": ${left}`) })
      }
    }
  }
  if (mission.state === 'failed' && mission.stateReason) {
    out.push({
      kind: 'pitfall',
      text: clip(`A mission to "${mission.goal}" failed: ${mission.stateReason}`)
    })
  }
  return out.filter((item) => item.text.length > 0).slice(0, 10)
}
