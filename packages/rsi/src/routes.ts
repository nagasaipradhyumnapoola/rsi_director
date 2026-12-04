import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReasonerRoute } from '@director/core'
import { runProcess, type RunResult, type RunSpec } from '@director/proc'

export type ReasonerCall = { system: string; prompt: string; maxOutputTokens: number }

export type ReasonerReply = {
  text: string
  inputTokens: number
  outputTokens: number
  /** What the route reported it cost, when it does. */
  usdReported: number | null
}

/** What a route needs from outside; tests replace each. */
export type RouteDeps = {
  fetch: typeof fetch
  /** Reads the route's key from the credential store; the key goes nowhere but the request. */
  key: (account: string) => Promise<string | null>
  run: (spec: RunSpec) => Promise<RunResult>
  signal?: AbortSignal
}

/** The credential each API route reads its key from. CLI routes use their own sign-in. */
export const keyAccount = (route: ReasonerRoute): string | null =>
  route.kind === 'anthropic' || route.kind === 'openai' || route.kind === 'openai-compatible'
    ? `reasoner.${route.kind}`
    : null

const TIMEOUT_MS = 5 * 60_000

async function postJson(
  deps: RouteDeps,
  url: string,
  headers: Record<string, string>,
  body: unknown
): Promise<Record<string, unknown>> {
  const signal = deps.signal
    ? AbortSignal.any([deps.signal, AbortSignal.timeout(TIMEOUT_MS)])
    : AbortSignal.timeout(TIMEOUT_MS)
  const response = await deps.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
    redirect: 'error'
  })
  const text = await response.text()
  if (!response.ok) {
    // The provider's message helps; the request, which holds the key, is never echoed.
    throw new Error(`The reasoner's API answered ${response.status}: ${text.slice(0, 300)}`)
  }
  return JSON.parse(text) as Record<string, unknown>
}

async function needKey(deps: RouteDeps, route: ReasonerRoute): Promise<string> {
  const account = keyAccount(route) as string
  const key = await deps.key(account)
  if (!key) {
    throw new Error(`No key for ${route.kind}. A person sets it with director reasoner key.`)
  }
  return key
}

const num = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : 0)

async function anthropic(route: ReasonerRoute, call: ReasonerCall, deps: RouteDeps) {
  const reply = await postJson(
    deps,
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': await needKey(deps, route), 'anthropic-version': '2023-06-01' },
    {
      model: route.model,
      max_tokens: call.maxOutputTokens,
      system: call.system,
      messages: [{ role: 'user', content: call.prompt }]
    }
  )
  const content = Array.isArray(reply.content) ? reply.content : []
  const usage = (reply.usage ?? {}) as Record<string, unknown>
  return {
    text: content
      .map((part: { text?: unknown }) => (typeof part.text === 'string' ? part.text : ''))
      .join(''),
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    usdReported: null
  }
}

async function openai(route: ReasonerRoute, call: ReasonerCall, deps: RouteDeps) {
  const compatible = route.kind === 'openai-compatible'
  const key = compatible ? await deps.key('reasoner.openai-compatible') : await needKey(deps, route)
  const url = compatible
    ? `${route.baseUrl}/chat/completions`
    : 'https://api.openai.com/v1/chat/completions'
  const reply = await postJson(deps, url, key ? { authorization: `Bearer ${key}` } : {}, {
    model: route.model,
    // Compatible servers mostly know only the older name for the cap.
    [compatible ? 'max_tokens' : 'max_completion_tokens']: call.maxOutputTokens,
    messages: [
      { role: 'system', content: call.system },
      { role: 'user', content: call.prompt }
    ]
  })
  const choices = Array.isArray(reply.choices) ? reply.choices : []
  const message = (choices[0] as { message?: { content?: unknown } } | undefined)?.message
  const usage = (reply.usage ?? {}) as Record<string, unknown>
  return {
    text: typeof message?.content === 'string' ? message.content : '',
    inputTokens: num(usage.prompt_tokens),
    outputTokens: num(usage.completion_tokens),
    usdReported: null
  }
}

/** OpenCode settings that deny every tool, so the reasoner can only answer. */
export const OPENCODE_NO_TOOLS = {
  permission: { edit: 'deny', bash: 'deny', webfetch: 'deny', external_directory: 'deny' },
  tools: {
    bash: false,
    edit: false,
    write: false,
    patch: false,
    read: false,
    grep: false,
    glob: false,
    list: false,
    webfetch: false,
    todowrite: false,
    todoread: false,
    task: false
  }
}

/** The argv for a CLI route. Each runs without tools that write, in an empty folder. */
export function cliSpec(
  route: ReasonerRoute,
  call: ReasonerCall
): { program: string; args: string[]; input?: string; env?: Record<string, string> } {
  const prompt = `${call.system}\n\n${call.prompt}`
  if (route.kind === 'claude-code') {
    return {
      program: 'claude',
      args: [
        '-p',
        '--output-format',
        'json',
        '--model',
        route.model,
        '--tools',
        '',
        '--max-turns',
        '1'
      ],
      input: prompt
    }
  }
  if (route.kind === 'codex') {
    return {
      program: 'codex',
      args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-m', route.model, '-'],
      input: prompt
    }
  }
  if (prompt.length > 24_000) {
    throw new Error('The opencode route takes the request as an argument; lower digestChars.')
  }
  // OpenCode has no flag that turns tools off, so its configuration denies every one. `--` keeps
  // the request from being read as an option.
  return {
    program: 'opencode',
    args: ['run', '-m', route.model, '--', prompt],
    env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(OPENCODE_NO_TOOLS) }
  }
}

async function cli(
  route: ReasonerRoute,
  call: ReasonerCall,
  deps: RouteDeps
): Promise<ReasonerReply> {
  const spec = cliSpec(route, call)
  const cwd = await mkdtemp(join(tmpdir(), 'director-reasoner-'))
  try {
    const result = await deps.run({
      ...spec,
      env: { ...process.env, ...spec.env },
      cwd,
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: 512 * 1024,
      signal: deps.signal
    })
    if (result.code !== 0) {
      throw new Error(
        `${spec.program} exited ${result.code}: ${result.stderr.trim().slice(0, 300)}`
      )
    }
    if (route.kind !== 'claude-code') {
      return { text: result.stdout, inputTokens: 0, outputTokens: 0, usdReported: null }
    }
    const reply = JSON.parse(result.stdout) as Record<string, unknown>
    const usage = (reply.usage ?? {}) as Record<string, unknown>
    return {
      text: typeof reply.result === 'string' ? reply.result : '',
      inputTokens: num(usage.input_tokens),
      outputTokens: num(usage.output_tokens),
      usdReported: typeof reply.total_cost_usd === 'number' ? reply.total_cost_usd : null
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

/** Asks the configured route once. */
export function callRoute(
  route: ReasonerRoute,
  call: ReasonerCall,
  deps: RouteDeps
): Promise<ReasonerReply> {
  switch (route.kind) {
    case 'anthropic':
      return anthropic(route, call, deps)
    case 'openai':
    case 'openai-compatible':
      return openai(route, call, deps)
    default:
      return cli(route, call, deps)
  }
}

export const defaultRouteDeps = (key: RouteDeps['key']): RouteDeps => ({
  fetch: globalThis.fetch,
  key,
  run: runProcess
})
