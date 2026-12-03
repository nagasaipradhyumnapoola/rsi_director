import { subjectHash } from '@director/core'
import { EXIT } from '../exit.js'
import { formatApprovals, usd } from '../format.js'
import { budgetFlags, codeOf, need, print, UsageError, type Command } from './context.js'

const reasonOf = (values: Record<string, unknown>) =>
  typeof values.reason === 'string' ? { reason: values.reason } : {}

export const pause: Command = async (client, args, values, io) => {
  const mission = await client.call('mission.pause', {
    mission: need(args, 0, 'a mission ID'),
    ...reasonOf(values)
  })
  print(io, mission, () => `Mission ${mission.id} is paused. Runs already going finish first.`)
  return EXIT.ok
}

export const resume: Command = async (client, args, _values, io) => {
  const mission = await client.call('mission.resume', { mission: need(args, 0, 'a mission ID') })
  print(io, mission, () => `Mission ${mission.id} is ${mission.state}.`)
  return EXIT.ok
}

export const cancel: Command = async (client, args, values, io) => {
  const mission = await client.call('mission.cancel', {
    mission: need(args, 0, 'a mission ID'),
    ...reasonOf(values)
  })
  print(io, mission, () => `Mission ${mission.id} is cancelled.`)
  return EXIT.ok
}

export const budget: Command = async (client, args, values, io) => {
  const patch = budgetFlags(values)
  if (Object.keys(patch).length === 0) {
    throw new UsageError(
      'Name a limit: --max-usd, --max-turns, --max-minutes, --workers or --retries.'
    )
  }
  const mission = await client.call('budget.update', {
    mission: need(args, 0, 'a mission ID'),
    patch,
    ...(await codeOf(values, io))
  })
  const limits = mission.budget
  print(
    io,
    mission,
    () =>
      `Mission ${mission.id}: ${limits.maxTurns} turns, ${usd(limits.maxUsd)}, ${limits.maxMinutes} min, ${limits.maxParallelWorkers} workers.`
  )
  return EXIT.ok
}

export const approvals: Command = async (client, args, _values, io) => {
  const list = await client.call('approval.list', { mission: need(args, 0, 'a mission ID') })
  print(io, list, () => (list.length > 0 ? formatApprovals(list).join('\n') : 'No approvals.'))
  return EXIT.ok
}

/** Shows exactly what is being decided, then binds the decision to that. */
const decide =
  (decision: 'grant' | 'decline'): Command =>
  async (client, args, values, io) => {
    const approval = await client.call('approval.get', { id: need(args, 0, 'an approval ID') })
    if (!io.json) {
      io.out(
        `${decision === 'grant' ? 'Granting' : 'Declining'}: ${formatApprovals([approval]).join('')}`
      )
    }
    const decided = await client.call('approval.decide', {
      id: approval.id,
      decision,
      shownHash: subjectHash(approval.action, approval.subject),
      ...(await codeOf(values, io))
    })
    print(io, decided, () => `Approval ${decided.id} is ${decided.state}.`)
    return EXIT.ok
  }

export const approve = decide('grant')
export const decline = decide('decline')

export const service: Command = async (client, args, _values, io) => {
  const action = args[0] ?? 'status'
  if (action === 'status') {
    const status = await client.call('service.status', {})
    print(io, status, () =>
      [
        `Director service ${status.version}, pid ${status.pid}, since ${status.startedAt}`,
        `Profile:   ${status.profile}`,
        `Providers: ${status.providers.join(', ')}`,
        `Missions with work left: ${status.activeMissions}`,
        `Terminal approvals: ${status.terminalApprovals ? 'on' : 'off'}`
      ].join('\n')
    )
    return EXIT.ok
  }
  if (action === 'stop') {
    await client.call('service.stop', {})
    print(io, { stopping: true }, () => 'The Director service is stopping.')
    return EXIT.ok
  }
  throw new UsageError(`director service takes status or stop, not ${action}.`)
}
