import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import {
  DEFAULT_BUDGET,
  DirectorError,
  budgetWidens,
  personRequired,
  type BudgetLimits,
  type DirectorEngine,
  type TaskSpec
} from '@director/core'
import { Params, type Channel, type Method, type ServiceStatus } from '@director/protocol'
import { headCommit, repoRoot, type Git } from '@director/git'
import { parseScript, type Provider } from '@director/providers'
import { evidenceHandlers } from './evidence-handlers.js'
import type { Followers, Push } from './followers.js'
import { improvementHandlers } from './improvement-handlers.js'
import { memoryHandlers } from './memory-handlers.js'
import type { Reasoner } from './reasoner.js'
import type { MissionRunner } from './runner.js'
import { codeMatches, turnOff, turnOn, type TerminalApprovals } from './terminal-approvals.js'

export type Session = { channel: Channel; push: Push; owner: object }

export type HandlerContext = {
  engine: DirectorEngine
  runner: MissionRunner
  followers: Followers
  providers: ReadonlyMap<string, Provider>
  git: Git
  /** Lives only in this process, so nothing on disk can turn terminal approvals on. */
  state: TerminalApprovals
  reasoner: Reasoner
  info: Omit<ServiceStatus, 'terminalApprovals' | 'providers' | 'activeMissions'>
  stop: () => void
}

type Handler = (params: Params, session: Session) => unknown
export type Handlers = Record<Exclude<Method, 'hello'>, Handler>

const invalid = (message: string) => new DirectorError('invalid_argument', message)
const BUDGET_KEYS = Object.keys(DEFAULT_BUDGET) as Array<keyof BudgetLimits>

function parseBudget(
  value: Record<string, unknown> | undefined
): Partial<BudgetLimits> | undefined {
  if (!value) {
    return undefined
  }
  const patch: Partial<BudgetLimits> = {}
  for (const [key, limit] of Object.entries(value)) {
    if (!(BUDGET_KEYS as string[]).includes(key)) {
      throw invalid(`Unknown budget limit ${key}. Use ${BUDGET_KEYS.join(', ')}.`)
    }
    if (typeof limit !== 'number') {
      throw invalid(`${key} must be a number.`)
    }
    patch[key as keyof BudgetLimits] = limit
  }
  return patch
}

function parseTasks(list: unknown[] | undefined, goal: string): TaskSpec[] {
  if (!list) {
    return [{ key: 'main', title: goal.slice(0, 200), spec: goal, dependsOn: [], writeScope: [] }]
  }
  return list.map((item, index) => {
    const task = new Params(item, `tasks[${index}]`)
    const title = task.str('title', 200)
    return {
      key: task.str('key', 64),
      title,
      spec: task.optStr('spec', 20_000) ?? title,
      dependsOn: task.optStrList('dependsOn', 100, 64) ?? [],
      writeScope: task.optStrList('writeScope', 100) ?? []
    }
  })
}

export function createHandlers(ctx: HandlerContext): Handlers {
  const { engine, runner, followers } = ctx
  const mission = (params: Params) => engine.resolveMission(params.str('mission', 64))
  const personAllowed = (session: Session, params: Params) =>
    session.channel === 'person' || codeMatches(ctx.state, params.optStr('code', 32))
  const touched = (missionId: string) => {
    followers.changed(missionId)
    runner.kick(missionId)
  }

  return {
    ...evidenceHandlers({
      engine,
      runner,
      profileDir: ctx.info.profile,
      personAllowed,
      mission,
      changed: (missionId) => followers.changed(missionId)
    }),
    ...memoryHandlers({ engine, personAllowed }),
    ...improvementHandlers({ engine, reasoner: ctx.reasoner, personAllowed, mission }),
    'service.status': (_params, session) => ({
      ...ctx.info,
      terminalApprovals: ctx.state.on,
      ...(session.channel === 'person' && ctx.state.code ? { terminalCode: ctx.state.code } : {}),
      providers: [...ctx.providers.keys()],
      activeMissions: engine
        .listMissions(10_000)
        .filter((item) => !['verified', 'failed', 'cancelled'].includes(item.state)).length
    }),
    'service.stop': () => {
      setImmediate(ctx.stop)
      return { stopping: true }
    },
    'terminal.allow': (params, session) => {
      // Only the desktop may lend its authority to the terminal; the terminal cannot grant itself.
      if (session.channel !== 'person') {
        throw personRequired('turn terminal approvals on or off')
      }
      if (params.bool('allowed')) {
        return { terminalApprovals: true, code: turnOn(ctx.state) }
      }
      turnOff(ctx.state)
      return { terminalApprovals: false }
    },
    'project.add': async (params) => {
      const path = params.str('path', 1_000)
      if (!isAbsolute(path)) {
        throw invalid(`Give the project's folder as an absolute path, not ${path}.`)
      }
      if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
        throw invalid(`No folder at ${path}.`)
      }
      const root = await repoRoot(ctx.git, path)
      if (!root) {
        throw invalid(`${path} is not inside a git repository. Run git init there first.`)
      }
      return engine.registerProject(resolve(root), params.optStr('name', 64))
    },
    'project.list': () => engine.listProjects(),
    'mission.start': async (params, session) => {
      const goal = params.str('goal', 4_000)
      const provider = params.optStr('provider', 64) ?? 'scripted'
      if (!ctx.providers.has(provider)) {
        throw invalid(
          `Unknown provider ${provider}. This Director has ${[...ctx.providers.keys()].join(', ')}.`
        )
      }
      const budget = parseBudget(params.optRecord('budget'))
      if (budget && budgetWidens(DEFAULT_BUDGET, budget) && !personAllowed(session, params)) {
        throw personRequired('start a mission with a budget above the defaults')
      }
      // Missions run under the active policy; trying a candidate or an old version is a person's
      // experiment.
      const active = engine.improvement.activePolicy()
      const asked = params.optStr('policy', 16)
      if (asked && asked !== active.id && !personAllowed(session, params)) {
        throw personRequired('start a mission under a policy that is not the active one')
      }
      const policy = asked ? engine.improvement.getPolicy(asked) : active
      const providerOptions = params.optRecord('providerOptions') ?? {}
      if (provider === 'scripted') {
        parseScript(providerOptions)
      }
      const project = engine.findProject(params.str('project', 1_000))
      const created = engine.createMission({
        project: project.id,
        goal,
        tasks: parseTasks(params.optList('tasks', 100), goal),
        provider,
        providerOptions,
        outcomes: params.optStrList('outcomes', 50),
        budget: { ...policy.policy.budget, ...budget },
        policyVersion: policy.id,
        // Real agents start from here; scripted runs never touch the repository.
        startCommit: await headCommit(ctx.git, project.repoRoot)
      })
      touched(created.id)
      return created
    },
    'mission.list': (params) => engine.listMissions(params.optInt('limit', 1, 1_000)),
    'mission.status': (params) => engine.missionDetail(mission(params).id),
    'mission.events': (params) =>
      engine.events(
        mission(params).id,
        params.optInt('after', 0, Number.MAX_SAFE_INTEGER) ?? 0,
        params.optInt('limit', 1, 500) ?? 500
      ),
    'mission.follow': (params, session) => {
      const { id } = mission(params)
      const after = params.optInt('after', 0, Number.MAX_SAFE_INTEGER) ?? 0
      return { sub: followers.add(session.owner, id, after, session.push), missionId: id }
    },
    'mission.unfollow': (params, session) => {
      const sub = params.int('sub', 1, Number.MAX_SAFE_INTEGER)
      if (!followers.remove(session.owner, sub)) {
        throw new DirectorError('not_found', `No follow ${sub} on this connection.`)
      }
      return { sub }
    },
    'mission.pause': (params) => {
      const paused = engine.pause(mission(params).id, params.optStr('reason', 500) ?? null)
      touched(paused.id)
      return paused
    },
    'mission.resume': (params) => {
      const resumed = engine.resume(mission(params).id)
      touched(resumed.id)
      return resumed
    },
    'mission.cancel': (params) =>
      runner.cancel(mission(params).id, params.optStr('reason', 500) ?? null),
    'budget.update': (params, session) => {
      const patch = parseBudget(params.optRecord('patch'))
      if (!patch || Object.keys(patch).length === 0) {
        throw invalid('Name at least one budget limit to change.')
      }
      const updated = engine.updateBudget(mission(params).id, patch, personAllowed(session, params))
      touched(updated.id)
      return updated
    },
    'approval.list': (params) => engine.missionDetail(mission(params).id).approvals,
    'approval.get': (params) => engine.getApproval(params.str('id', 64)),
    'approval.decide': (params, session) => {
      if (!personAllowed(session, params)) {
        throw personRequired('decide an approval')
      }
      const decided = engine.decideApproval(
        params.str('id', 64),
        params.oneOf('decision', ['grant', 'decline'] as const),
        params.str('shownHash', 128),
        session.channel === 'person' ? 'person:desktop' : 'person:terminal'
      )
      followers.changed(decided.missionId)
      return decided
    }
  }
}
