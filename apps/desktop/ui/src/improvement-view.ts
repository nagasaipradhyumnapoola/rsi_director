import { call } from './api.js'
import { h, mount } from './dom.js'
import { usd, when } from './format.js'

type Route = { kind: string; model: string; baseUrl?: string }
type Config = {
  enabled: boolean
  route: Route
  dailyUsd: number
  perRunUsd: number
  perRunOutputTokens: number
  digestChars: number
}
type Status = {
  config: Config
  spentTodayUsd: number
  keys: Record<string, boolean>
  activePolicy: string
  openProposals: number
}
type Proposal = {
  id: string
  summary: string
  rationale: string
  patch: unknown
  createdAt: string
}
type Version = {
  id: string
  parent: string | null
  state: string
  note: string
  policy: { notes: string[]; budget: Record<string, number>; packChars: number }
}
type Stats = {
  policyVersion: string
  missions: number
  verified: number
  failed: number
  usd: number
}

const ROUTES = ['anthropic', 'openai', 'openai-compatible', 'claude-code', 'codex', 'opencode']

const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, label, input)

/**
 * The self-improvement loop for a person: the reasoner's route, key and limits, what it proposed,
 * and the policy versions. A key typed here goes to the credential store and is never shown again.
 */
export async function showImprovement(
  target: HTMLElement,
  person: boolean,
  report: (e: unknown) => void
): Promise<void> {
  async function render(): Promise<void> {
    const [status, proposals, versions, stats] = await Promise.all([
      call<Status>('reasoner.status'),
      call<Proposal[]>('proposal.list', { state: 'open' }),
      call<Version[]>('policy.list'),
      call<Stats[]>('policy.stats')
    ])
    const { config } = status
    const enabled = h('input', { type: 'checkbox', checked: config.enabled, disabled: !person })
    const kind = h(
      'select',
      { disabled: !person },
      ...ROUTES.map((name) => h('option', { value: name }, name))
    )
    kind.value = config.route.kind
    const model = h('input', { value: config.route.model, disabled: !person })
    const baseUrl = h('input', {
      value: config.route.baseUrl ?? '',
      placeholder: 'https://… (openai-compatible)',
      disabled: !person
    })
    const daily = h('input', { type: 'number', value: String(config.dailyUsd), disabled: !person })
    const perRun = h('input', {
      type: 'number',
      value: String(config.perRunUsd),
      disabled: !person
    })
    const save = () =>
      act('reasoner.configure', {
        config: {
          ...config,
          enabled: enabled.checked,
          route: {
            kind: kind.value,
            model: model.value.trim(),
            ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : {})
          },
          dailyUsd: Number(daily.value),
          perRunUsd: Number(perRun.value)
        }
      })
    const keyRoute = h(
      'select',
      { disabled: !person },
      ...Object.keys(status.keys).map((name) => h('option', { value: name }, name))
    )
    const key = h('input', { type: 'password', placeholder: 'Paste a key', disabled: !person })
    const storeKey = () => {
      const value = key.value.trim()
      key.value = ''
      if (value) {
        void act('reasoner.setKey', { route: keyRoute.value, key: value })
      }
    }
    mount(
      target,
      h(
        'p',
        {},
        `Spent today: ${usd(status.spentTodayUsd)} of ${usd(config.dailyUsd)}. Active policy: ${status.activePolicy}.`
      ),
      h('div', { class: 'row' }, field('On', enabled), field('Route', kind), field('Model', model)),
      h(
        'div',
        { class: 'row' },
        field('Base URL', baseUrl),
        field('Daily $', daily),
        field('Per run $', perRun)
      ),
      h('button', { class: 'primary', disabled: !person, onclick: save }, 'Save reasoner settings'),
      h(
        'p',
        { class: 'muted' },
        'Keys: ',
        Object.entries(status.keys)
          .map(([name, stored]) => `${name} ${stored ? 'stored' : 'none'}`)
          .join(', '),
        '. CLI routes use that CLI’s own sign-in.'
      ),
      h(
        'div',
        { class: 'row' },
        keyRoute,
        key,
        h('button', { disabled: !person, onclick: storeKey }, 'Store key'),
        h(
          'button',
          { disabled: !person, onclick: () => act('reasoner.clearKey', { route: keyRoute.value }) },
          'Remove key'
        )
      ),
      h('h3', {}, `Proposals (${proposals.length})`),
      ...proposals.map((proposal) =>
        h(
          'div',
          { class: 'card' },
          h('strong', {}, proposal.summary),
          h('p', {}, proposal.rationale),
          h('pre', { class: 'mono' }, JSON.stringify(proposal.patch, null, 2)),
          h('p', { class: 'muted' }, when(proposal.createdAt)),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                class: 'primary',
                disabled: !person,
                onclick: () => act('proposal.accept', { id: proposal.id })
              },
              'Accept as candidate'
            ),
            h(
              'button',
              { disabled: !person, onclick: () => act('proposal.dismiss', { id: proposal.id }) },
              'Dismiss'
            )
          )
        )
      ),
      h('h3', {}, 'Policy versions'),
      ...versions.map((version) => {
        const row = stats.find((item) => item.policyVersion === version.id)
        return h(
          'div',
          { class: 'card' },
          h('strong', {}, `${version.id} · ${version.state}`),
          version.parent ? ` from ${version.parent}` : null,
          h('p', {}, version.note),
          ...version.policy.notes.map((note) => h('p', { class: 'mono' }, `note: ${note}`)),
          h(
            'p',
            { class: 'muted' },
            row
              ? `${row.missions} missions, ${row.verified} verified, ${row.failed} failed, ${usd(row.usd)}`
              : 'No missions yet'
          ),
          version.state === 'active'
            ? null
            : h(
                'button',
                { disabled: !person, onclick: () => act('policy.promote', { id: version.id }) },
                version.state === 'retired' ? 'Roll back to this' : 'Promote'
              )
        )
      })
    )
  }
  function act(method: string, params: Record<string, unknown>): Promise<void> {
    return call(method, params).then(render).catch(report)
  }
  await render()
}
