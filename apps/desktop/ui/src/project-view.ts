import { call } from './api.js'
import { h, mount } from './dom.js'
import { stateClass, when } from './format.js'

type Entry = {
  id: string
  kind: string
  text: string
  state: string
  pinned: boolean
  source: string
}
type Check = { name: string; program: string; args: string[]; required: boolean }
type Evaluator = {
  version: number
  updatedAt: string
  updatedBy: string
  checks: Check[]
  protectedPaths: string[]
  sensitiveFields: string[]
}

const KINDS = ['fact', 'convention', 'pitfall', 'outcome']

function evaluatorSection(
  project: string,
  evaluator: Evaluator | null,
  rerender: () => void,
  report: (e: unknown) => void
) {
  const editor = h('textarea', {
    class: 'mono',
    placeholder:
      '{ "checks": [{ "name": "tests", "program": "pnpm", "args": ["test"], "required": true }], "protectedPaths": ["tests"] }'
  })
  if (evaluator) {
    const { checks, protectedPaths, sensitiveFields } = evaluator
    editor.value = JSON.stringify({ checks, protectedPaths, sensitiveFields }, null, 2)
  }
  const save = () => {
    let config: unknown
    try {
      config = JSON.parse(editor.value)
    } catch (error) {
      report(error)
      return
    }
    call('evaluator.set', { project, config }).then(rerender).catch(report)
  }
  return h(
    'section',
    {},
    h('h3', {}, 'Evaluator'),
    evaluator
      ? h(
          'p',
          { class: 'muted' },
          `Version ${evaluator.version}, set by ${evaluator.updatedBy} at ${when(evaluator.updatedAt)}`
        )
      : h(
          'p',
          { class: 'warn' },
          'No evaluator: candidates from real agents wait until you set one.'
        ),
    editor,
    h('button', { class: 'primary', onclick: save }, 'Save evaluator')
  )
}

function entryRow(entry: Entry, rerender: () => void, report: (e: unknown) => void) {
  const act = (method: string, params: Record<string, unknown>) => () =>
    call(method, params).then(rerender).catch(report)
  return h(
    'li',
    { class: 'card' },
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'badge' }, entry.kind),
      h(
        'span',
        { class: `badge ${stateClass(entry.state === 'proposed' ? 'pending' : '')}` },
        entry.state
      ),
      entry.pinned ? h('span', { class: 'badge good' }, 'pinned') : null,
      h('span', { class: 'muted' }, entry.source)
    ),
    h('p', {}, entry.text),
    h(
      'div',
      { class: 'row' },
      entry.state === 'proposed'
        ? h(
            'button',
            { class: 'primary', onclick: act('memory.accept', { id: entry.id }) },
            'Accept'
          )
        : null,
      entry.state === 'active'
        ? h(
            'button',
            { onclick: act('memory.pin', { id: entry.id, pinned: !entry.pinned }) },
            entry.pinned ? 'Unpin' : 'Pin'
          )
        : null,
      h('button', { onclick: act('memory.forget', { id: entry.id }) }, 'Forget')
    )
  )
}

export async function showProject(
  target: HTMLElement,
  project: string,
  report: (e: unknown) => void
): Promise<void> {
  const render = async () => {
    const [evaluator, entries] = await Promise.all([
      call<Evaluator | null>('evaluator.get', { project }),
      call<Entry[]>('memory.list', { project })
    ])
    const kind = h('select', {}, ...KINDS.map((item) => h('option', { value: item }, item)))
    const text = h('input', {
      type: 'text',
      placeholder: 'Something every task in this project should know'
    })
    const add = (event: SubmitEvent) => {
      event.preventDefault()
      call('memory.add', { project, kind: kind.value, text: text.value }).then(render).catch(report)
    }
    const proposed = entries.filter((entry) => entry.state === 'proposed')
    const active = entries.filter((entry) => entry.state === 'active')
    mount(
      target,
      h('h2', {}, project),
      evaluatorSection(project, evaluator, () => void render(), report),
      h('h3', {}, `Proposed memory (${proposed.length})`),
      h(
        'p',
        { class: 'muted' },
        'Suggested by missions from agents’ own words. None reaches a prompt until you accept it.'
      ),
      h(
        'ul',
        { class: 'plain' },
        ...proposed.map((entry) => entryRow(entry, () => void render(), report))
      ),
      h('h3', {}, `Memory (${active.length})`),
      h(
        'form',
        { class: 'row', onsubmit: add },
        kind,
        text,
        h('button', { type: 'submit' }, 'Add')
      ),
      h(
        'ul',
        { class: 'plain' },
        ...active.map((entry) => entryRow(entry, () => void render(), report))
      )
    )
  }
  await render()
}
