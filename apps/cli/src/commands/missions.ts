import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { StartMission } from '@director/protocol'
import { EXIT } from '../exit.js'
import { formatDetail, formatMissions, formatProjects } from '../format.js'
import {
  budgetFlags,
  codeOf,
  need,
  numberFlag,
  print,
  UsageError,
  type Command
} from './context.js'
import { followMission } from './watch.js'

export const project: Command = async (client, args, values, io) => {
  const action = args[0] ?? 'list'
  if (action === 'list') {
    const projects = await client.call('project.list', {})
    print(io, projects, () => formatProjects(projects))
    return EXIT.ok
  }
  if (action === 'add') {
    const path = resolve(io.cwd, need(args, 1, 'the project folder'))
    const name = typeof values.name === 'string' ? values.name : undefined
    const added = await client.call('project.add', { path, ...(name ? { name } : {}) })
    print(io, added, () => `Project ${added.name}: ${added.repoRoot}`)
    return EXIT.ok
  }
  throw new UsageError(`director project takes add or list, not ${action}.`)
}

/** A plan file holds what is awkward on a command line: tasks, budgets, provider options. */
async function readPlan(path: string): Promise<Partial<StartMission>> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new UsageError(
      `Could not read the plan ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UsageError(`The plan ${path} must hold a JSON object.`)
  }
  return value as Partial<StartMission>
}

export const start: Command = async (client, args, values, io) => {
  const plan = typeof values.plan === 'string' ? await readPlan(resolve(io.cwd, values.plan)) : {}
  const projectRef = need(args, 0, 'a project name')
  const goal = args.slice(1).join(' ').trim() || plan.goal
  if (!goal) {
    throw new UsageError('Give the goal after the project, or in the plan file.')
  }
  const budget = { ...plan.budget, ...budgetFlags(values) }
  const mission = await client.call('mission.start', {
    ...plan,
    project: projectRef,
    goal,
    ...(typeof values.provider === 'string' ? { provider: values.provider } : {}),
    ...(typeof values.policy === 'string' ? { policy: values.policy } : {}),
    ...(Object.keys(budget).length > 0 ? { budget } : {}),
    ...(await codeOf(values, io))
  })
  if (values.follow) {
    if (!io.json) {
      io.out(`Started mission ${mission.id}.`)
    }
    return followMission(client, mission.id, io)
  }
  print(
    io,
    mission,
    () =>
      `Started mission ${mission.id}. Follow it with director follow ${mission.id.slice(0, 12)}.`
  )
  return EXIT.ok
}

export const list: Command = async (client, _args, values, io) => {
  const limit = numberFlag(values, 'limit')
  const missions = await client.call('mission.list', limit === undefined ? {} : { limit })
  print(io, missions, () => formatMissions(missions))
  return EXIT.ok
}

export const status: Command = async (client, args, _values, io) => {
  const detail = await client.call('mission.status', { mission: need(args, 0, 'a mission ID') })
  print(io, detail, () => formatDetail(detail))
  return EXIT.ok
}
