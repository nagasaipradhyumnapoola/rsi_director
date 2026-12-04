import { call, onPush, session } from './api.js'
import { byId, h, mount } from './dom.js'
import { stateClass } from './format.js'
import { followEnded, receiveEvent, showMission } from './mission-view.js'
import { showProject } from './project-view.js'
import { showSettings } from './settings-view.js'

type Mission = { id: string; goal: string; state: string; projectId: string }
type Project = { id: string; name: string; repoRoot: string }

const state = { person: false, view: 'missions' as 'missions' | 'settings', selected: '' }

function report(error: unknown): void {
  const box = byId('error')
  mount(box, error instanceof Error ? error.message : String(error))
  box.hidden = false
  setTimeout(() => {
    box.hidden = true
  }, 8_000)
}

function header(): void {
  mount(
    byId('person'),
    state.person
      ? h('span', { class: 'badge good' }, 'You can approve')
      : h('span', { class: 'badge warn', title: 'See Settings' }, 'Read-only')
  )
}

async function startForm(projects: Project[]): Promise<HTMLElement> {
  const status = await call<{ providers: string[] }>('service.status')
  const project = h(
    'select',
    {},
    ...projects.map((item) => h('option', { value: item.name }, item.name))
  )
  const provider = h(
    'select',
    {},
    ...status.providers.map((item) => h('option', { value: item }, item))
  )
  const goal = h('input', { type: 'text', placeholder: 'What should the agents do?' })
  const start = (event: SubmitEvent) => {
    event.preventDefault()
    call<Mission>('mission.start', {
      project: project.value,
      goal: goal.value,
      provider: provider.value
    })
      .then((mission) => select(mission.id))
      .catch(report)
  }
  return h(
    'form',
    { class: 'stack', onsubmit: start },
    project,
    provider,
    goal,
    h('button', { class: 'primary', type: 'submit' }, 'Start mission')
  )
}

async function sidebar(): Promise<void> {
  const [missions, projects] = await Promise.all([
    call<Mission[]>('mission.list', { limit: 100 }),
    call<Project[]>('project.list')
  ])
  const folder = h('input', { type: 'text', placeholder: 'Absolute path to a git repository' })
  const addProject = (event: SubmitEvent) => {
    event.preventDefault()
    call('project.add', { path: folder.value }).then(sidebar).catch(report)
  }
  mount(
    byId('sidebar'),
    h('h3', {}, 'Missions'),
    projects.length > 0 ? await startForm(projects) : null,
    h(
      'ul',
      { class: 'plain' },
      ...missions.map((mission) =>
        h(
          'li',
          {
            class: mission.id === state.selected ? 'selected' : '',
            onclick: () => select(mission.id)
          },
          h('span', { class: `dot ${stateClass(mission.state)}` }),
          mission.goal
        )
      )
    ),
    h('h3', {}, 'Projects'),
    h(
      'ul',
      { class: 'plain' },
      ...projects.map((project) =>
        h(
          'li',
          {
            class: project.name === state.selected ? 'selected' : '',
            title: project.repoRoot,
            onclick: () => select(project.name)
          },
          project.name
        )
      )
    ),
    h(
      'form',
      { class: 'stack', onsubmit: addProject },
      folder,
      h('button', { type: 'submit' }, 'Add project')
    )
  )
}

function select(id: string): void {
  state.view = 'missions'
  state.selected = id
  void refresh()
}

async function refresh(): Promise<void> {
  header()
  await sidebar()
  const main = byId('main')
  if (state.view === 'settings') {
    await showSettings(main, state.person, report, () => void boot())
  } else if (state.selected.startsWith('msn_')) {
    await showMission(main, state.selected, report)
  } else if (state.selected) {
    await showProject(main, state.selected, report)
  } else {
    mount(main, h('p', { class: 'muted' }, 'Pick a mission or a project, or start one.'))
  }
}

async function boot(): Promise<void> {
  const info = await session('status')
  state.person = info.person
  await refresh()
}

byId('settings').addEventListener('click', () => {
  state.view = 'settings'
  void refresh().catch(report)
})

void onPush((push) => {
  if (push.push === 'event') {
    receiveEvent(push.sub, push.event, report)
  } else if (push.push === 'ended') {
    followEnded(push.sub)
    void sidebar().catch(report)
  } else {
    state.person = push.person
    header()
  }
})
setInterval(() => void sidebar().catch(report), 5_000)
void boot().catch(report)
