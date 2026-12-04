import type { MemoryEntry } from '@director/core'
import { EXIT } from '../exit.js'
import { codeOf, need, print, UsageError, type Command } from './context.js'

const formatEntry = (entry: MemoryEntry): string =>
  `${entry.id}  ${entry.state.padEnd(9)} ${entry.pinned ? 'pinned ' : ''}[${entry.kind}] ${entry.text}`

const ACTIONS = ['list', 'add', 'accept', 'pin', 'unpin', 'forget', 'compact'] as const

/**
 * `memory <project>` lists entries; the other actions change memory and need a person.
 *   memory add <project> <kind> "<text>"   memory accept|pin|unpin|forget <entry>
 *   memory compact "<text>" <entry> <entry> ...
 */
export const memory: Command = async (client, args, values, io) => {
  const action = (ACTIONS as readonly string[]).includes(args[0] ?? '') ? args[0] : 'list'
  const rest = action === args[0] ? args.slice(1) : args
  if (action === 'list') {
    const states = values.all === true ? ['proposed', 'active', 'forgotten'] : undefined
    const entries = await client.call('memory.list', {
      project: need(rest, 0, 'a project'),
      ...(states ? { states: states as MemoryEntry['state'][] } : {})
    })
    print(io, entries, () =>
      entries.length > 0 ? entries.map(formatEntry).join('\n') : 'No memory for this project yet.'
    )
    return EXIT.ok
  }
  const code = await codeOf(values, io)
  let entry: MemoryEntry
  if (action === 'add') {
    entry = await client.call('memory.add', {
      project: need(rest, 0, 'a project'),
      kind: need(rest, 1, 'a kind: fact, convention, pitfall or outcome') as MemoryEntry['kind'],
      text: need(rest, 2, 'the text to remember'),
      ...code
    })
  } else if (action === 'compact') {
    const ids = rest.slice(1)
    if (ids.length < 2) {
      throw new UsageError('Give the new text, then two or more entries to fold into it.')
    }
    entry = await client.call('memory.compact', {
      text: need(rest, 0, 'the new text'),
      ids,
      ...code
    })
  } else if (action === 'pin' || action === 'unpin') {
    entry = await client.call('memory.pin', {
      id: need(rest, 0, 'an entry'),
      pinned: action === 'pin',
      ...code
    })
  } else {
    const method = action === 'accept' ? 'memory.accept' : 'memory.forget'
    entry = await client.call(method, { id: need(rest, 0, 'an entry'), ...code })
  }
  print(io, entry, () => formatEntry(entry))
  return EXIT.ok
}
