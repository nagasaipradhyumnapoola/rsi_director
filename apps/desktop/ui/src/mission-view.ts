import { call, follow, unfollow, type MissionEventView } from './api.js'
import { h, mount } from './dom.js'
import { eventLine, stateClass, subjectLines, usd, when } from './format.js'

type Approval = {
  id: string
  action: string
  subject: Record<string, string>
  state: string
  requestedAt: string
  expiresAt: string
  shownHash: string
}
type Task = { key: string; title: string; state: string; stateReason: string | null }
type Detail = {
  mission: { id: string; goal: string; state: string; stateReason: string | null; provider: string }
  tasks: Task[]
  budget: { usdSpent: number; limits: { maxUsd: number }; turnsUsed: number }
  approvals: Approval[]
}

let current: { sub: number; missionId: string } | null = null
let renderCurrent: (() => Promise<void>) | null = null
let pending = false
const events: MissionEventView[] = []

/** What a person sees before deciding: the exact action and subject the decision binds to. */
function approvalCard(approval: Approval, refresh: () => void, report: (e: unknown) => void) {
  const decide = (decision: 'grant' | 'decline') => () =>
    call('approval.decide', { id: approval.id, decision, shownHash: approval.shownHash })
      .then(refresh)
      .catch(report)
  return h(
    'div',
    { class: 'card' },
    h(
      'div',
      { class: 'row' },
      h('strong', {}, approval.action),
      h('span', { class: `badge ${stateClass(approval.state)}` }, approval.state)
    ),
    h('p', { class: 'muted' }, `Requested ${when(approval.requestedAt)}`),
    h(
      'dl',
      {},
      ...subjectLines(approval.subject).flatMap(([key, value]) => [
        h('dt', {}, key),
        h('dd', { class: 'mono' }, value)
      ])
    ),
    h('p', { class: 'muted' }, `Expires ${when(approval.expiresAt)}`),
    approval.state === 'pending'
      ? h(
          'div',
          { class: 'row' },
          h('button', { class: 'primary', onclick: decide('grant') }, 'Grant'),
          h('button', { onclick: decide('decline') }, 'Decline')
        )
      : null
  )
}

export async function showMission(
  target: HTMLElement,
  missionId: string,
  report: (error: unknown) => void
): Promise<void> {
  if (current && current.missionId !== missionId) {
    await unfollow(current.sub).catch(() => undefined)
    current = null
    events.length = 0
  }
  const log = h('ol', { class: 'events mono' })
  const render = async () => {
    const detail = await call<Detail>('mission.status', { mission: missionId })
    const { mission, tasks, budget, approvals } = detail
    const control = (method: string, label: string) =>
      h(
        'button',
        { onclick: () => call(method, { mission: mission.id }).then(render).catch(report) },
        label
      )
    mount(
      target,
      h('h2', {}, mission.goal),
      h(
        'div',
        { class: 'row' },
        h('span', { class: `badge ${stateClass(mission.state)}` }, mission.state),
        h(
          'span',
          { class: 'muted' },
          `${mission.id} · ${mission.provider} · ${usd(budget.usdSpent)} of ${usd(budget.limits.maxUsd)}`
        ),
        control('mission.pause', 'Pause'),
        control('mission.resume', 'Resume'),
        control('mission.cancel', 'Cancel')
      ),
      mission.stateReason ? h('p', { class: 'muted' }, mission.stateReason) : null,
      h('h3', {}, 'Approvals'),
      approvals.length > 0
        ? h('div', {}, ...approvals.map((item) => approvalCard(item, () => void render(), report)))
        : h('p', { class: 'muted' }, 'None.'),
      h('h3', {}, 'Tasks'),
      h(
        'table',
        {},
        ...tasks.map((task) =>
          h(
            'tr',
            {},
            h('td', { class: 'mono' }, task.key),
            h('td', {}, task.title),
            h('td', {}, h('span', { class: `badge ${stateClass(task.state)}` }, task.state)),
            h('td', { class: 'muted' }, task.stateReason ?? '')
          )
        )
      ),
      h('h3', {}, 'Events'),
      log
    )
    for (const event of events) {
      log.append(h('li', {}, `${when(event.at)}  ${eventLine(event)}`))
    }
  }
  await render()
  if (!current) {
    const after = events.at(-1)?.seq ?? 0
    current = await follow(missionId, after)
  }
  renderCurrent = render
}

/** Called for each pushed event; redraws at most every 250 ms while events stream in. */
export function receiveEvent(sub: number, event: MissionEventView, report: (e: unknown) => void) {
  if (current?.sub !== sub) {
    return
  }
  events.push(event)
  if (pending) {
    return
  }
  pending = true
  setTimeout(() => {
    pending = false
    renderCurrent?.().catch(report)
  }, 250)
}

export function followEnded(sub: number): void {
  if (current?.sub === sub) {
    current = { ...current, sub: -1 }
  }
}
