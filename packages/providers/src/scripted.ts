import type { DispatchReceipt, DispatchRequest, QueryResult } from '@director/core'
import type { EmitEvent, Provider } from './provider.js'
import { parseScript, stepFor, type ScriptStep } from './script.js'

type Run = {
  request: DispatchRequest
  emit: EmitEvent
  status: 'accepted' | 'running' | 'completed' | 'failed'
  timers: NodeJS.Timeout[]
}

/**
 * Plays a mission from a script instead of running an agent: for demos, tests and trying
 * Director without spending anything. Runs live in memory, so after a restart it truthfully
 * reports that it no longer has them.
 */
export class ScriptedProvider implements Provider {
  readonly name = 'scripted'
  private readonly runs = new Map<string, Run>()

  async send(request: DispatchRequest, emit: EmitEvent): Promise<DispatchReceipt> {
    const existing = this.runs.get(request.operationId)
    if (existing) {
      return { providerRef: `scripted:${request.operationId}` }
    }
    const script = parseScript(request.providerOptions)
    const step = stepFor(script, request.taskKey, request.attempt)
    const run: Run = { request, emit, status: 'accepted', timers: [] }
    this.runs.set(request.operationId, run)
    this.play(run, step, script.delayMs)
    return { providerRef: `scripted:${request.operationId}` }
  }

  async query(operationId: string): Promise<QueryResult> {
    const run = this.runs.get(operationId)
    return run ? { status: run.status } : { status: 'not_found' }
  }

  async cancel(operationId: string): Promise<void> {
    const run = this.runs.get(operationId)
    if (run && (run.status === 'accepted' || run.status === 'running')) {
      this.finish(run)
      run.status = 'failed'
      run.emit({ operationId, eventId: 'end', kind: 'failed', reason: 'cancelled' })
    }
  }

  async close(): Promise<void> {
    for (const run of this.runs.values()) {
      this.finish(run)
    }
    this.runs.clear()
  }

  private play(run: Run, step: ScriptStep, delayMs: number): void {
    const { operationId, taskKey, attempt, writeScope } = run.request
    const later = (n: number, fn: () => void) => {
      run.timers.push(setTimeout(fn, delayMs * n))
    }
    later(1, () => {
      run.status = 'running'
      run.emit({ operationId, eventId: 'started', kind: 'started' })
    })
    if (step.outcome === 'hang') {
      return
    }
    later(2, () =>
      run.emit({
        operationId,
        eventId: 'usage',
        kind: 'usage',
        inputTokens: step.inputTokens,
        outputTokens: step.outputTokens,
        costUsd: step.costUsd
      })
    )
    later(3, () => {
      this.finish(run)
      if (step.outcome === 'fail') {
        run.status = 'failed'
        run.emit({ operationId, eventId: 'end', kind: 'failed', reason: 'the script failed it' })
        return
      }
      run.status = 'completed'
      run.emit({
        operationId,
        eventId: 'end',
        kind: 'completed',
        handoff: {
          summary: step.summary ?? `Scripted run of ${taskKey}, attempt ${attempt}.`,
          candidateVersion: null,
          changedPaths: writeScope,
          checksRun: [],
          unresolved: []
        }
      })
    })
  }

  private finish(run: Run): void {
    for (const timer of run.timers) {
      clearTimeout(timer)
    }
    run.timers = []
  }
}
