import { DirectorDb, DirectorEngine, manualClock, DEFAULT_REASONER } from '@director/core'
import { describe, expect, it } from 'vitest'
import { MemoryCredentialStore, storeCall } from './credentials.js'
import { parseProposals } from './prompt.js'
import { replayMission } from './replay.js'
import { callRoute, cliSpec, type RouteDeps } from './routes.js'
import { reviewMission } from './run.js'

const SECRET = 'sk-test-0123456789abcdef'
const by = 'person:desktop'

function engineWithMission(state: 'verified' | 'failed' = 'failed') {
  const engine = new DirectorEngine(new DirectorDb(':memory:', manualClock()))
  engine.registerProject('/tmp/rsi-fixture', 'fixture')
  const created = engine.createMission({
    project: 'fixture',
    goal: 'Add a health check. token=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    tasks: [
      {
        key: 'a',
        title: 'Health check',
        spec: 'Add /health',
        dependsOn: [],
        writeScope: ['src/health']
      }
    ],
    provider: 'scripted',
    policyVersion: 'v0',
    startCommit: 'abc1234'
  })
  engine.db.run(
    'UPDATE missions SET state = ?, state_reason = ? WHERE id = ?',
    state,
    'checks failed',
    created.id
  )
  return { engine, missionId: created.id }
}

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> }

function fakeFetch(reply: unknown, sent: Sent[], status = 200): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    sent.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)) as Record<string, unknown>
    })
    return new Response(JSON.stringify(reply), { status })
  }) as typeof fetch
}

const deps = (fetchImpl: typeof fetch, store = new MemoryCredentialStore()): RouteDeps => ({
  fetch: fetchImpl,
  key: (account) => store.get(account),
  run: () => Promise.reject(new Error('no CLI in tests'))
})

const anthropicReply = (text: string) => ({
  content: [{ type: 'text', text }],
  usage: { input_tokens: 1_000, output_tokens: 200 }
})

describe('credential store', () => {
  it('never puts a key in an argument list', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const call = storeCall(platform, 'set', 'reasoner.anthropic', SECRET, {})
      expect(call.args.join(' ')).not.toContain(SECRET)
      expect(call.input).toContain(SECRET)
    }
    expect(() => storeCall('linux', 'get', 'Bad Name')).toThrow(/cannot name/)
  })

  it('refuses keys a store tool could misread', async () => {
    const store = new MemoryCredentialStore()
    await expect(store.set('reasoner.openai', 'has space in it')).rejects.toThrow(/no spaces/)
    await expect(store.set('reasoner.openai', "a';rm -rf")).rejects.toThrow()
  })
})

describe('routes', () => {
  it('sends the key only in its header and caps output tokens', async () => {
    const store = new MemoryCredentialStore()
    await store.set('reasoner.anthropic', SECRET)
    const sent: Sent[] = []
    const reply = await callRoute(
      { kind: 'anthropic', model: 'claude-haiku-5-5' },
      { system: 's', prompt: 'p', maxOutputTokens: 321 },
      deps(fakeFetch(anthropicReply('hi'), sent), store)
    )
    expect(reply).toMatchObject({ text: 'hi', inputTokens: 1_000, outputTokens: 200 })
    expect(sent[0]?.headers['x-api-key']).toBe(SECRET)
    expect(sent[0]?.body.max_tokens).toBe(321)
    expect(JSON.stringify(sent[0]?.body)).not.toContain(SECRET)
  })

  it('fails without a key and does not echo the request on an error', async () => {
    const route = { kind: 'openai', model: 'gpt-5' } as const
    const call = { system: 's', prompt: 'p', maxOutputTokens: 100 }
    await expect(callRoute(route, call, deps(fakeFetch({}, [])))).rejects.toThrow(/No key/)
    const store = new MemoryCredentialStore()
    await store.set('reasoner.openai', SECRET)
    const failing = callRoute(route, call, deps(fakeFetch({ error: 'bad' }, [], 401), store))
    await expect(failing).rejects.toThrow(/answered 401/)
    await expect(failing).rejects.not.toThrow(SECRET)
  })

  it('runs CLI routes without write tools', () => {
    const call = { system: 's', prompt: 'p', maxOutputTokens: 100 }
    expect(cliSpec({ kind: 'claude-code', model: 'sonnet' }, call).args).toEqual(
      expect.arrayContaining(['--tools', '', '--max-turns', '1'])
    )
    const opencode = cliSpec({ kind: 'opencode', model: 'anthropic/claude-haiku-5-5' }, call)
    expect(opencode.args.at(-2)).toBe('--')
    const config = JSON.parse(opencode.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      permission: Record<string, string>
      tools: Record<string, boolean>
    }
    expect(Object.values(config.permission).every((value) => value === 'deny')).toBe(true)
    expect(Object.values(config.tools).every((value) => value === false)).toBe(true)
    expect(config.tools).toMatchObject({ bash: false, edit: false, write: false })
    expect(cliSpec({ kind: 'codex', model: 'gpt-5' }, call).args).toEqual(
      expect.arrayContaining(['--sandbox', 'read-only'])
    )
  })
})

const configure = (engine: DirectorEngine) =>
  engine.improvement.configureReasoner(
    {
      ...DEFAULT_REASONER,
      enabled: true,
      route: {
        kind: 'anthropic',
        model: 'claude-haiku-5-5',
        usdPerMillionInput: 1,
        usdPerMillionOutput: 5
      }
    },
    by
  )

describe('reasoner review', () => {
  it('stores proposals, prices tokens, redacts the digest and never repeats it', async () => {
    const { engine, missionId } = engineWithMission()
    configure(engine)
    const store = new MemoryCredentialStore()
    await store.set('reasoner.anthropic', SECRET)
    const sent: Sent[] = []
    const text = JSON.stringify({
      proposals: [
        {
          summary: 'Test first',
          rationale: 'It failed checks',
          patch: { notes: ['Run the checks before handing off'] }
        },
        { summary: 'Spend more', rationale: 'x', patch: { budget: { maxUsd: 100 } } }
      ]
    })
    const outcome = await reviewMission(
      engine,
      missionId,
      deps(fakeFetch(anthropicReply(text), sent), store)
    )
    if ('skipped' in outcome) {
      throw new Error(outcome.skipped)
    }
    expect(outcome.proposals).toHaveLength(1)
    expect(outcome.rejected[0]).toMatch(/only narrow/)
    expect(outcome.run).toMatchObject({ state: 'done', usd: 0.002 })
    const prompt = JSON.stringify(sent[0]?.body)
    expect(prompt).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(engine.improvement.activePolicy().policy.notes).toEqual([])
    const again = await reviewMission(
      engine,
      missionId,
      deps(fakeFetch(anthropicReply(text), sent), store)
    )
    expect(again).toEqual({ skipped: 'the reasoner has already seen this digest' })
    expect(sent).toHaveLength(1)
  })

  it('does nothing while off and records a failed reply', async () => {
    const { engine, missionId } = engineWithMission()
    const sent: Sent[] = []
    expect(await reviewMission(engine, missionId, deps(fakeFetch({}, sent)))).toEqual({
      skipped: 'the reasoner is off'
    })
    configure(engine)
    const store = new MemoryCredentialStore()
    await store.set('reasoner.anthropic', SECRET)
    const outcome = await reviewMission(
      engine,
      missionId,
      deps(fakeFetch(anthropicReply('no json'), sent), store)
    )
    expect(outcome).toMatchObject({
      run: { state: 'failed', error: expect.stringMatching(/JSON/) }
    })
  })

  it('reads proposals around prose and caps how many', () => {
    const list = Array.from({ length: 5 }, () => ({ summary: 's', rationale: 'r', patch: {} }))
    expect(
      parseProposals(`Sure:\n\`\`\`json\n${JSON.stringify({ proposals: list })}\n\`\`\``)
    ).toHaveLength(3)
    expect(() => parseProposals('{"nope": 1}')).toThrow(/no proposals/)
  })
})

describe('replay', () => {
  it('shows what tasks would start with under a candidate, changing nothing', () => {
    const { engine, missionId } = engineWithMission()
    engine.addMemory('fixture', 'convention', 'Health endpoints return JSON', by)
    engine.improvement.createCandidate('v0', { notes: ['Write the test first'] }, 'try', by)
    const replay = replayMission(engine, missionId, 'v1')
    expect(replay.tasks[0]?.before).not.toContain('Write the test first')
    expect(replay.tasks[0]?.after).toContain('- [policy] Write the test first')
    expect(engine.getMission(missionId).policyVersion).toBe('v0')
  })
})
