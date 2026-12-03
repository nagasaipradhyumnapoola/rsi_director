import type { Approval, Mission, MissionDetail, MissionEvent, Project } from '@director/core'

export const usd = (value: number): string => `$${value.toFixed(2)}`

const pad = (text: string, width: number): string => text.padEnd(width)

const shortId = (id: string): string => id.slice(0, 12)

export function formatProjects(projects: Project[]): string {
  if (projects.length === 0) {
    return 'No projects yet. Add one with director project add <folder>.'
  }
  return projects.map((project) => `${pad(project.name, 20)} ${project.repoRoot}`).join('\n')
}

export function formatMissions(missions: Mission[]): string {
  if (missions.length === 0) {
    return 'No missions yet. Start one with director start <project> "<goal>".'
  }
  return missions
    .map(
      (mission) =>
        `${shortId(mission.id)}  ${pad(mission.state, 9)}  ${pad(mission.provider, 10)}  ${mission.goal.split('\n')[0]?.slice(0, 60) ?? ''}`
    )
    .join('\n')
}

export function formatApprovals(approvals: Approval[]): string[] {
  return approvals.map((approval) => {
    const subject = Object.entries(approval.subject)
      .map(([key, value]) => `${key}=${value}`)
      .join(' ')
    return `${approval.id}  ${pad(approval.state, 8)}  ${approval.action} ${subject}`
  })
}

export function formatDetail(detail: MissionDetail): string {
  const { mission, tasks, budget } = detail
  const lines = [
    `Mission ${mission.id}  ${mission.state}${mission.stateReason ? ` (${mission.stateReason})` : ''}`,
    `Goal:     ${mission.goal}`,
    `Provider: ${mission.provider}`,
    `Budget:   ${budget.turnsUsed} of ${budget.limits.maxTurns} turns, ${usd(budget.usdSpent)} of ${usd(budget.limits.maxUsd)} spent` +
      (budget.usdReserved > 0 ? `, ${usd(budget.usdReserved)} held` : '') +
      `, ${budget.minutesElapsed} of ${budget.limits.maxMinutes} min`
  ]
  if (budget.unreportedAttempts > 0) {
    lines.push(
      `          ${budget.unreportedAttempts} run(s) reported no cost and were charged the estimate`
    )
  }
  lines.push('Tasks:')
  for (const task of tasks) {
    const attempts = detail.attempts.filter((attempt) => attempt.taskId === task.id).length
    const after = task.dependsOn.length > 0 ? `  after ${task.dependsOn.join(', ')}` : ''
    lines.push(
      `  ${pad(task.state, 9)}  ${pad(task.key, 12)}  ${task.title}${after}  (${attempts} attempt${attempts === 1 ? '' : 's'})`
    )
  }
  const approvals = formatApprovals(detail.approvals)
  lines.push(
    approvals.length > 0 ? 'Approvals:' : 'Approvals: none',
    ...approvals.map((line) => `  ${line}`)
  )
  return lines.join('\n')
}

function describe(event: MissionEvent): string {
  const p = event.payload
  const reason = typeof p.reason === 'string' && p.reason ? ` (${p.reason})` : ''
  switch (event.type) {
    case 'mission.state':
      return `mission ${String(p.from)} -> ${String(p.to)}${reason}`
    case 'task.state':
      return `task ${String(p.task ?? '')} ${String(p.from)} -> ${String(p.to)}${reason}`
    case 'attempt.claimed':
      return `task ${String(p.task)} attempt ${String(p.attempt)} claimed`
    case 'provider.usage':
      return `task ${String(p.task)} used ${String(p.inputTokens)} in / ${String(p.outputTokens)} out tokens${typeof p.costUsd === 'number' ? `, ${usd(p.costUsd)}` : ''}`
    case 'budget.settled':
      return `task ${String(p.task ?? '')} charged ${usd(Number(p.usd ?? 0))}`
    default: {
      const task = typeof p.task === 'string' ? `task ${p.task} ` : ''
      return `${event.type} ${task}`.trim() + reason
    }
  }
}

export function formatEvent(event: MissionEvent): string {
  const time = event.at.slice(11, 19)
  return `${time}  ${String(event.seq).padStart(4)}  ${describe(event)}`
}
