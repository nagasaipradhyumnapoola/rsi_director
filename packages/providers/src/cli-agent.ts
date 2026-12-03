import type { DispatchReceipt, DispatchRequest, Handoff, QueryResult } from '@director/core'
import { runProcess } from '@director/proc'
import { agentOptions, type AgentOptions } from './agent-options.js'
import type { AgentParser, Outcome } from './agent-parser.js'
import { buildPrompt } from './prompt.js'
import type { EmitEvent, Provider } from './provider.js'
import type { Workspace, Workspaces } from './workspace.js'

export type CliAgentConfig = {
  workspaces: Workspaces
  /** The program to run instead of the agent's own; tests point this at a fake. */
  program?: string
  /** Arguments put before the agent's own, such as a script for `program` to run. */
  prefixArgs?: string[]
  env?: NodeJS.ProcessEnv
}

/** How one agent's CLI is started for a request. */
export type Launch = {
  args: string[]
  input: string
  /** Variables added to the agent's environment, such as a config it must run under. */
  env?: Record<string, string>
}

type Run = {
  request: DispatchRequest
  emit: EmitEvent
  status: 'accepted' | 'running' | 'completed' | 'failed'
  abort: AbortController
  done: Promise<void>
}

/** Progress events kept per run; a chatty agent should not fill the event log. */
const MAX_PROGRESS = 200

/**
 * Runs a coding agent's CLI in a checkout of its own and reports what it did. Runs live in
 * memory: after a restart the provider truthfully says it no longer has them, and Director sends
 * the request again into a fresh checkout. A service that dies leaves its agent processes
 * running until they finish; nothing records them.
 */
export abstract class CliAgentProvider implements Provider {
  abstract readonly name: string
  protected abstract readonly program: string
  private readonly runs = new Map<string, Run>()

  constructor(private readonly config: CliAgentConfig) {}

  protected abstract launch(
    request: DispatchRequest,
    prompt: string,
    workspace: Workspace,
    options: AgentOptions
  ): Launch

  protected abstract parser(): AgentParser

  async send(request: DispatchRequest, emit: EmitEvent): Promise<DispatchReceipt> {
    const receipt = { providerRef: `${this.name}:${request.operationId}` }
    if (this.runs.has(request.operationId)) {
      return receipt
    }
    const run = { request, emit, status: 'accepted', abort: new AbortController() } as Run
    this.runs.set(request.operationId, run)
    run.done = this.execute(run)
    return receipt
  }

  async query(operationId: string): Promise<QueryResult> {
    const run = this.runs.get(operationId)
    return run ? { status: run.status } : { status: 'not_found' }
  }

  async cancel(operationId: string): Promise<void> {
    this.runs.get(operationId)?.abort.abort()
  }

  async close(): Promise<void> {
    const runs = [...this.runs.values()]
    for (const run of runs) {
      run.abort.abort()
    }
    await Promise.all(runs.map((run) => run.done))
    this.runs.clear()
  }

  private async execute(run: Run): Promise<void> {
    const { request } = run
    const { operationId } = request
    let workspace: Workspace | null = null
    let outcome: { handoff: Handoff } | { reason: string }
    try {
      const options = agentOptions(request.providerOptions)
      workspace = await this.config.workspaces.prepare(request)
      if (run.abort.signal.aborted) {
        throw new Error('cancelled')
      }
      run.status = 'running'
      run.emit({ operationId, eventId: 'started', kind: 'started' })
      const ended = await this.runAgent(run, workspace, options)
      outcome = ended.ok
        ? {
            handoff: await this.config.workspaces.finish(request, workspace, {
              summary: ended.summary,
              candidateVersion: null,
              changedPaths: [],
              checksRun: [],
              unresolved: []
            })
          }
        : { reason: ended.reason }
    } catch (error) {
      outcome = { reason: error instanceof Error ? error.message : String(error) }
    }
    if (workspace) {
      await this.config.workspaces.release(request, workspace).catch(() => undefined)
    }
    if ('handoff' in outcome) {
      run.status = 'completed'
      run.emit({ operationId, eventId: 'end', kind: 'completed', handoff: outcome.handoff })
    } else {
      run.status = 'failed'
      run.emit({ operationId, eventId: 'end', kind: 'failed', reason: outcome.reason })
    }
  }

  private async runAgent(run: Run, workspace: Workspace, options: AgentOptions): Promise<Outcome> {
    const { operationId } = run.request
    const parser = this.parser()
    const launch = this.launch(run.request, buildPrompt(run.request), workspace, options)
    let progress = 0
    const usage = { inputTokens: 0, outputTokens: 0, costUsd: null as number | null }
    const result = await runProcess({
      program: this.config.program ?? this.program,
      args: [...(this.config.prefixArgs ?? []), ...launch.args],
      cwd: workspace.path,
      env: { ...(this.config.env ?? process.env), ...launch.env },
      input: launch.input,
      timeoutMs: options.timeoutMs,
      maxOutputBytes: 256 * 1024,
      signal: run.abort.signal,
      onStdoutLine: (line) => {
        for (const item of parseLine(parser, line)) {
          if (item.kind === 'usage') {
            usage.inputTokens += item.inputTokens
            usage.outputTokens += item.outputTokens
            if (item.costUsd !== null) {
              usage.costUsd = (usage.costUsd ?? 0) + item.costUsd
            }
          } else if (progress < MAX_PROGRESS) {
            progress += 1
            run.emit({
              operationId,
              eventId: `p${progress}`,
              kind: 'progress',
              message: item.message
            })
          }
        }
      }
    })
    run.emit({ operationId, eventId: 'usage', kind: 'usage', ...usage })
    if (result.aborted) {
      return { ok: false, reason: 'cancelled' }
    }
    if (result.timedOut) {
      return {
        ok: false,
        reason: `${this.name} ran past its ${options.timeoutMs / 60_000} minutes`
      }
    }
    return parser.end(result.code, result.stderr)
  }
}

function parseLine(parser: AgentParser, line: string) {
  if (!line.startsWith('{')) {
    return []
  }
  try {
    const value: unknown = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? parser.line(value as Record<string, unknown>)
      : []
  } catch {
    return []
  }
}
