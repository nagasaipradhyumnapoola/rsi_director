import {
  DirectorError,
  personRequired,
  STARTING_POLICY,
  type DirectorEngine,
  type Policy,
  type MemoryEntry,
  type MemoryState
} from '@director/core'
import { buildPack, suggestionsFrom } from '@director/memory'
import type { Params } from '@director/protocol'
import type { Session } from './handlers.js'

const STATES: readonly MemoryState[] = ['proposed', 'active', 'forgotten']

/** The policy a mission runs under; one started before policies existed gets the starting one. */
function policyOf(engine: DirectorEngine, version: string): Policy {
  try {
    return engine.improvement.getPolicy(version).policy
  } catch (error) {
    if (error instanceof DirectorError && error.code === 'not_found') {
      return STARTING_POLICY
    }
    throw error
  }
}

/**
 * What each task of a mission starts with: its policy's notes and project memory, within the
 * policy's size. Only active entries are ever used.
 */
export function packsFor(engine: DirectorEngine, missionId: string) {
  const mission = engine.getMission(missionId)
  const policy = policyOf(engine, mission.policyVersion)
  const entries = engine.listMemory(mission.projectId, ['active'])
  const packs: Record<string, { id: string; text: string }> = {}
  if ((entries.length === 0 && policy.notes.length === 0) || policy.packChars === 0) {
    return packs
  }
  for (const task of engine.listTasks(missionId)) {
    const pack = buildPack(entries, task, policy.packChars, policy.notes)
    if (pack) {
      packs[task.key] = { id: pack.id, text: pack.text }
    }
  }
  return packs
}

/** Proposes what a settled mission suggests remembering; a person decides on each. */
export function proposeFromMission(engine: DirectorEngine, missionId: string): MemoryEntry[] {
  const detail = engine.missionDetail(missionId)
  return suggestionsFrom(detail)
    .map((item) => engine.proposeMemory(detail.mission.projectId, item.kind, item.text, missionId))
    .filter((entry): entry is MemoryEntry => entry !== null)
}

export type MemoryContext = {
  engine: DirectorEngine
  personAllowed: (session: Session, params: Params) => boolean
}

/** Reading memory is open to any client; changing it, accepting proposals included, is a person's. */
export function memoryHandlers(ctx: MemoryContext) {
  const { engine } = ctx
  const asPerson = (session: Session, params: Params, what: string): string => {
    if (!ctx.personAllowed(session, params)) {
      throw personRequired(what)
    }
    return session.channel === 'person' ? 'person:desktop' : 'person:terminal'
  }
  return {
    'memory.list': (params: Params) => {
      const states = params.optStrList('states', 3, 16)
      if (states?.some((state) => !STATES.includes(state as MemoryState))) {
        throw new DirectorError('invalid_argument', `States are ${STATES.join(', ')}.`)
      }
      return engine.listMemory(params.str('project', 1_000), states as MemoryState[] | undefined)
    },
    'memory.pack': (params: Params) => {
      const project = engine.findProject(params.str('project', 1_000))
      return buildPack(engine.listMemory(project.id, ['active']), {
        title: params.str('title', 200),
        spec: params.optStr('spec', 20_000) ?? '',
        writeScope: params.optStrList('writeScope', 100) ?? []
      })
    },
    'memory.add': (params: Params, session: Session) =>
      engine.addMemory(
        params.str('project', 1_000),
        params.str('kind', 32),
        params.str('text', 4_000),
        asPerson(session, params, 'add to project memory')
      ),
    'memory.accept': (params: Params, session: Session) =>
      engine.acceptMemory(params.str('id', 64), asPerson(session, params, 'accept a memory entry')),
    'memory.pin': (params: Params, session: Session) =>
      engine.pinMemory(
        params.str('id', 64),
        params.bool('pinned'),
        asPerson(session, params, 'pin a memory entry')
      ),
    'memory.forget': (params: Params, session: Session) =>
      engine.forgetMemory(params.str('id', 64), asPerson(session, params, 'forget a memory entry')),
    'memory.compact': (params: Params, session: Session) =>
      engine.compactMemory(
        params.optStrList('ids', 50, 64) ?? [],
        params.str('text', 4_000),
        asPerson(session, params, 'compact project memory')
      )
  }
}
