import { createHash } from 'node:crypto'
import type { MemoryEntry } from '@director/core'

export type PackTask = { title: string; spec: string; writeScope: readonly string[] }

export type ContextPack = { id: string; text: string; entryIds: string[] }

/** Characters of memory a task's prompt may carry. */
export const PACK_CHARS = 4_000

const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'are',
  'was',
  'not',
  'use',
  'all',
  'any',
  'its'
])

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((word) => word.length >= 3 && !STOP.has(word))
  )
}

/**
 * How well an entry fits a task: shared words, plus a strong boost when the entry names a path
 * the task may change. Conventions get a small floor, since they apply to most work.
 */
export function relevance(entry: MemoryEntry, task: PackTask, taskWords: Set<string>): number {
  let score = 0
  for (const word of words(entry.text)) {
    if (taskWords.has(word)) {
      score += 1
    }
  }
  const text = entry.text.toLowerCase()
  if (task.writeScope.some((path) => path && text.includes(path.toLowerCase()))) {
    score += 5
  }
  return entry.kind === 'convention' ? Math.max(score, 0.5) : score
}

const line = (entry: MemoryEntry) => `- [${entry.kind}] ${entry.text.replace(/\s+/g, ' ')}`

/**
 * The memory a task starts with: the policy's notes, then pinned entries, then the most relevant
 * active ones, until the pack is full. Only active entries, which a person wrote or accepted, are
 * ever used, and notes come only from a policy version a person promoted or chose to try.
 */
export function buildPack(
  entries: readonly MemoryEntry[],
  task: PackTask,
  maxChars = PACK_CHARS,
  notes: readonly string[] = []
): ContextPack | null {
  const noteLines: string[] = []
  let used = 0
  for (const note of notes) {
    const text = `- [policy] ${note.replace(/\s+/g, ' ')}`
    if (used + text.length + 1 <= maxChars) {
      noteLines.push(text)
      used += text.length + 1
    }
  }
  const live = entries.filter((entry) => entry.state === 'active')
  const taskWords = words(`${task.title} ${task.spec} ${task.writeScope.join(' ')}`)
  const ranked = live
    .filter((entry) => !entry.pinned)
    .map((entry) => ({ entry, score: relevance(entry, task, taskWords) }))
    .filter((item) => item.score > 0)
    .toSorted((a, b) => b.score - a.score || b.entry.createdAt.localeCompare(a.entry.createdAt))
    .map((item) => item.entry)
  const chosen: MemoryEntry[] = []
  for (const entry of [...live.filter((item) => item.pinned), ...ranked]) {
    const size = line(entry).length + 1
    if (used + size > maxChars) {
      continue
    }
    chosen.push(entry)
    used += size
  }
  if (chosen.length === 0 && noteLines.length === 0) {
    return null
  }
  const text = [...noteLines, ...chosen.map(line)].join('\n')
  const id = `pack_${createHash('sha256').update(text).digest('hex').slice(0, 16)}`
  return { id, text, entryIds: chosen.map((entry) => entry.id) }
}
