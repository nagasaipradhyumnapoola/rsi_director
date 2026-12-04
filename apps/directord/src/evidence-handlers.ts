import { mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  DirectorError,
  personRequired,
  type DirectorEngine,
  type Mission,
  type MissionEvent
} from '@director/core'
import type { ExportResult, Params } from '@director/protocol'
import { redactValue, writeEvidence } from '@director/verify'
import type { Session } from './handlers.js'
import type { MissionRunner } from './runner.js'

export type EvidenceContext = {
  engine: DirectorEngine
  runner: MissionRunner
  profileDir: string
  personAllowed: (session: Session, params: Params) => boolean
  mission: (params: Params) => Mission
  changed: (missionId: string) => void
}

const FINISHED = new Set(['verified', 'failed', 'cancelled'])

/** Every event of a mission, page by page. */
function allEvents(engine: DirectorEngine, missionId: string): MissionEvent[] {
  const out: MissionEvent[] = []
  let after = 0
  for (;;) {
    const page = engine.events(missionId, after, 500)
    out.push(...page)
    if (page.length < 500) {
      return out
    }
    after = page.at(-1)?.seq ?? after
  }
}

/** Handlers for the protected evaluator, verification and evidence export. */
export function evidenceHandlers(ctx: EvidenceContext) {
  const { engine } = ctx
  return {
    'evaluator.get': (params: Params) => engine.getEvaluator(params.str('project', 1_000)),
    'evaluator.set': (params: Params, session: Session) => {
      // Workers are judged by the evaluator, so only a person may change it.
      if (!ctx.personAllowed(session, params)) {
        throw personRequired('change a project evaluator')
      }
      const project = engine.findProject(params.str('project', 1_000))
      const by = session.channel === 'person' ? 'person:desktop' : 'person:terminal'
      const saved = engine.setEvaluator(project.id, params.optRecord('config') ?? {}, by)
      for (const item of engine.listMissions(10_000)) {
        if (item.projectId === project.id && !FINISHED.has(item.state)) {
          ctx.changed(item.id)
          ctx.runner.kick(item.id)
        }
      }
      return saved
    },
    'mission.verify': (params: Params) => {
      const { id } = ctx.mission(params)
      ctx.runner.kick(id)
      return engine.getMission(id)
    },
    'mission.export': async (params: Params): Promise<ExportResult> => {
      const { id, projectId } = ctx.mission(params)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const given = params.optStr('out', 1_000)
      const out = given ?? join(ctx.profileDir, 'exports', `${id}-${stamp}`)
      if (!isAbsolute(out)) {
        throw new DirectorError('invalid_argument', 'Give the export folder as an absolute path.')
      }
      if (!given) {
        await mkdir(join(ctx.profileDir, 'exports'), { recursive: true, mode: 0o700 })
      }
      const evaluator = engine.getEvaluator(projectId)
      const fields = evaluator?.sensitiveFields ?? []
      const json = (value: unknown) => `${JSON.stringify(redactValue(value, fields), null, 2)}\n`
      const events = allEvents(engine, id)
        .map((event) => JSON.stringify(redactValue(event, fields)))
        .join('\n')
      const manifest = await writeEvidence(out, [
        { name: 'mission.json', content: json(engine.missionDetail(id)) },
        { name: 'events.jsonl', content: events ? `${events}\n` : '' },
        { name: 'evaluator.json', content: json(evaluator) }
      ]).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST' || error.code === 'ENOENT') {
          throw new DirectorError(
            'invalid_argument',
            `Export to a new folder whose parent exists: ${out}`
          )
        }
        throw error
      })
      return { path: out, files: manifest.files.map(({ name, sha256 }) => ({ name, sha256 })) }
    }
  }
}
