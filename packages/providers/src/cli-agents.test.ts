import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DispatchRequest, ProviderEvent } from '@director/core'
import { afterEach, describe, expect, it } from 'vitest'
import type { CliAgentProvider } from './cli-agent.js'
import { ClaudeCodeProvider } from './claude-code.js'
import { CodexProvider } from './codex.js'
import { OpenCodeProvider } from './opencode.js'
import type { Workspaces } from './workspace.js'

/** Stands in for each agent CLI: records how it was called, then prints that CLI's events. */
const FAKE_AGENT = `
const fs = require('node:fs')
const [flavor, ...args] = process.argv.slice(2)
const mode = process.env.FAKE_MODE
let prompt = ''
process.stdin.on('data', (chunk) => { prompt += chunk })
process.stdin.on('end', () => {
  fs.writeFileSync('call.json', JSON.stringify({ args, prompt, config: process.env.OPENCODE_CONFIG_CONTENT, noProject: process.env.OPENCODE_DISABLE_PROJECT_CONFIG }))
  const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
  if (mode === 'hang') { setInterval(() => {}, 1000); return }
  if (flavor === 'claude') {
    say({ type: 'system', subtype: 'init', model: 'claude-test' })
    say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit' }] } })
    fs.writeFileSync('done.txt', 'yes')
    say({ type: 'result', subtype: mode === 'fail' ? 'error_max_turns' : 'success',
      is_error: mode === 'fail', result: 'Changed done.txt.\\nAll good.', total_cost_usd: 0.25,
      usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 } })
  } else if (flavor === 'codex') {
    say({ type: 'thread.started', thread_id: 't1' })
    say({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } })
    if (mode === 'fail') { say({ type: 'turn.failed', error: { message: 'model refused' } }); process.exit(1) }
    say({ type: 'item.completed', item: { type: 'agent_message', text: 'Codex did it.' } })
    say({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 3 } })
  } else {
    say({ type: 'tool_use', part: { tool: 'write' } })
    say({ type: 'text', part: { text: 'OpenCode did it.' } })
    say({ type: 'step_finish', part: { cost: 0.1, tokens: { input: 4, output: 2, reasoning: 1, cache: { read: 1, write: 0 } } } })
    if (mode === 'fail') { say({ type: 'error', error: { name: 'APIError', data: { message: 'rate limited' } } }); process.exit(1) }
  }
})
`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function deferred<T>() {
  const out = {} as { promise: Promise<T>; resolve: (value: T) => void }
  out.promise = new Promise<T>((done) => {
    out.resolve = done
  })
  return out
}

type Flavor = 'claude' | 'codex' | 'opencode'
const PROVIDERS = { claude: ClaudeCodeProvider, codex: CodexProvider, opencode: OpenCodeProvider }

function setup(flavor: Flavor, mode = 'ok') {
  const dir = mkdtempSync(join(tmpdir(), 'director-agent-'))
  dirs.push(dir)
  const script = join(dir, 'fake-agent.cjs')
  writeFileSync(script, FAKE_AGENT)
  const released: string[] = []
  const workspaces: Workspaces = {
    prepare: async (request) => {
      const path = join(dir, `${request.taskKey}-${request.attempt}`)
      mkdirSync(path)
      return { path, start: 'base' }
    },
    finish: async (_request, workspace, handoff) => ({
      ...handoff,
      candidateVersion: 'cand',
      changedPaths: [workspace.path]
    }),
    release: async (_request, workspace) => {
      released.push(workspace.path)
    }
  }
  const provider: CliAgentProvider = new PROVIDERS[flavor]({
    workspaces,
    program: process.execPath,
    prefixArgs: [script, flavor],
    env: { ...process.env, FAKE_MODE: mode }
  })
  const events: ProviderEvent[] = []
  const { promise: ended, resolve: settle } = deferred<ProviderEvent>()
  const emit = (event: ProviderEvent) => {
    events.push(event)
    if (event.kind === 'completed' || event.kind === 'failed') {
      settle(event)
    }
  }
  const call = () => JSON.parse(readFileSync(join(dir, 'main-1', 'call.json'), 'utf8'))
  return { provider, events, ended, released, call, emit }
}

const request = (providerOptions: Record<string, unknown> = {}): DispatchRequest => ({
  operationId: 'op_1',
  missionId: 'msn_1',
  taskKey: 'main',
  attempt: 1,
  provider: 'x',
  providerOptions,
  repoRoot: '/repo',
  startCommit: 'abc',
  baseCommits: [],
  goal: 'Make it work',
  title: 'Fix the thing',
  spec: 'Fix the thing properly.',
  writeScope: ['src'],
  contextPack: null
})

describe('CLI agent providers', () => {
  it('runs Claude Code in its checkout and reports cost, progress and the summary', async () => {
    const { provider, events, ended, released, call, emit } = setup('claude')
    await provider.send(request({ model: 'opus' }), emit)
    const end = await ended
    expect(end).toMatchObject({
      kind: 'completed',
      handoff: { summary: 'Changed done.txt.\nAll good.', candidateVersion: 'cand' }
    })
    expect(events.map((event) => event.kind)).toEqual([
      'started',
      'progress',
      'progress',
      'usage',
      'completed'
    ])
    expect(events.find((event) => event.kind === 'usage')).toMatchObject({
      inputTokens: 15,
      outputTokens: 7,
      costUsd: 0.25
    })
    const { args, prompt } = call()
    expect(args).toEqual(expect.arrayContaining(['--print', 'stream-json', 'acceptEdits', 'opus']))
    expect(prompt).toContain('Goal: Make it work')
    expect(prompt).toContain('Change only these paths: src.')
    expect(released).toHaveLength(1)
    expect(await provider.query('op_1')).toEqual({ status: 'completed' })
    expect(await provider.query('op_2')).toEqual({ status: 'not_found' })
  })

  it('reports why a run failed', async () => {
    const claude = setup('claude', 'fail')
    await claude.provider.send(request(), claude.emit)
    expect(await claude.ended).toMatchObject({
      kind: 'failed',
      reason: 'Changed done.txt. All good.'
    })
    const codex = setup('codex', 'fail')
    await codex.provider.send(request(), codex.emit)
    expect(await codex.ended).toMatchObject({ kind: 'failed', reason: 'codex: model refused' })
    const opencode = setup('opencode', 'fail')
    await opencode.provider.send(request(), opencode.emit)
    expect(await opencode.ended).toMatchObject({ kind: 'failed', reason: 'opencode: rate limited' })
  })

  it('runs Codex and OpenCode with their own flags', async () => {
    const codex = setup('codex')
    await codex.provider.send(request(), codex.emit)
    expect(await codex.ended).toMatchObject({ handoff: { summary: 'Codex did it.' } })
    expect(codex.call().args).toEqual(expect.arrayContaining(['exec', '--json', 'workspace-write']))
    expect(codex.events.find((event) => event.kind === 'usage')).toMatchObject({ costUsd: null })

    const opencode = setup('opencode')
    await opencode.provider.send(request(), opencode.emit)
    expect(await opencode.ended).toMatchObject({ handoff: { summary: 'OpenCode did it.' } })
    const call = opencode.call()
    const { permission, agent } = JSON.parse(call.config)
    expect(Object.keys(permission)[0]).toBe('*')
    expect(permission).toMatchObject({ '*': 'deny', edit: 'allow', read: { '*.env': 'deny' } })
    expect(permission.bash).toBeUndefined()
    expect(agent.build.permission).toEqual(permission)
    expect(call.noProject).toBe('1')
    expect(opencode.events.find((event) => event.kind === 'usage')).toMatchObject({
      inputTokens: 5,
      outputTokens: 3,
      costUsd: 0.1
    })
  })

  it('stops a run on cancel and refuses options it does not allow', async () => {
    const hung = setup('codex', 'hang')
    await hung.provider.send(request(), hung.emit)
    await expect.poll(() => hung.events.some((event) => event.kind === 'started')).toBe(true)
    await hung.provider.cancel('op_1')
    expect(await hung.ended).toMatchObject({ kind: 'failed', reason: 'cancelled' })
    expect(hung.released).toHaveLength(1)

    const wide = setup('claude')
    await wide.provider.send(request({ permissionMode: 'bypassPermissions' }), wide.emit)
    expect(await wide.ended).toMatchObject({ kind: 'failed', reason: /permissionMode/ })
  })
})
