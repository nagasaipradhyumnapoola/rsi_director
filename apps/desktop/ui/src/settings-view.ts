import { call, session } from './api.js'
import { h, mount } from './dom.js'
import { when } from './format.js'
import { showImprovement } from './improvement-view.js'

type Status = {
  version: string
  pid: number
  profile: string
  startedAt: string
  providers: string[]
  activeMissions: number
  terminalApprovals: boolean
  terminalCode?: string
}

export async function showSettings(
  target: HTMLElement,
  person: boolean,
  report: (e: unknown) => void,
  restarted: () => void
): Promise<void> {
  const render = async () => {
    const status = await call<Status>('service.status')
    const improvement = h('div', {})
    void showImprovement(improvement, person, report).catch(report)
    const toggle = () =>
      call('terminal.allow', { allowed: !status.terminalApprovals }).then(render).catch(report)
    mount(
      target,
      h('h2', {}, 'Settings'),
      h('h3', {}, 'Terminal approvals'),
      h(
        'p',
        {},
        'When on, the director command can take person-only actions with --code, typing the code ',
        'shown here. Each code works once; five wrong codes turn this off. It resets when the ',
        'service restarts.'
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { class: status.terminalApprovals ? '' : 'primary', disabled: !person, onclick: toggle },
          status.terminalApprovals ? 'Turn off' : 'Turn on'
        ),
        status.terminalApprovals && status.terminalCode
          ? h(
              'span',
              { class: 'code mono', title: 'Type this when the terminal asks for the code' },
              status.terminalCode
            )
          : null
      ),
      h('h3', {}, 'Reasoner'),
      improvement,
      h('h3', {}, 'Service'),
      h(
        'dl',
        {},
        h('dt', {}, 'Version'),
        h('dd', {}, status.version),
        h('dt', {}, 'Process'),
        h('dd', {}, `${status.pid}, since ${when(status.startedAt)}`),
        h('dt', {}, 'Profile'),
        h('dd', { class: 'mono' }, status.profile),
        h('dt', {}, 'Agents'),
        h('dd', {}, status.providers.join(', ')),
        h('dt', {}, 'Missions with work left'),
        h('dd', {}, String(status.activeMissions))
      ),
      person
        ? null
        : h(
            'div',
            { class: 'card warn' },
            h(
              'p',
              {},
              'This service was started from the terminal and has missions in flight, so this window cannot take person-only actions yet. Restarting it ends the agents running now; their tasks are retried.'
            ),
            h(
              'button',
              { onclick: () => session('restart').then(restarted).catch(report) },
              'Restart the service now'
            )
          )
    )
  }
  await render()
}
