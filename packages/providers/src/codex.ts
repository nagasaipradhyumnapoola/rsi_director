import type { DispatchRequest } from '@director/core'
import type { AgentOptions } from './agent-options.js'
import {
  brief,
  clip,
  count,
  exitReason,
  record,
  text,
  type AgentParser,
  type Parsed
} from './agent-parser.js'
import { CliAgentProvider, type Launch } from './cli-agent.js'
import type { Workspace } from './workspace.js'

/** Codex in exec mode, reading its JSONL events. Its sandbox keeps writes inside the checkout. */
export class CodexProvider extends CliAgentProvider {
  readonly name = 'codex'
  protected readonly program = 'codex'

  protected launch(
    _request: DispatchRequest,
    prompt: string,
    workspace: Workspace,
    options: AgentOptions
  ): Launch {
    return {
      args: [
        'exec',
        '--json',
        '--sandbox',
        'workspace-write',
        '--ephemeral',
        '--cd',
        workspace.path,
        ...(options.model ? ['--model', options.model] : []),
        '-'
      ],
      input: prompt
    }
  }

  protected parser(): AgentParser {
    return new CodexParser()
  }
}

class CodexParser implements AgentParser {
  private lastMessage = ''
  private completed = false
  private failure: string | null = null

  line(value: Record<string, unknown>): Parsed[] {
    switch (value.type) {
      case 'thread.started':
        return [{ kind: 'progress', message: 'session started on Codex' }]
      case 'item.completed': {
        const item = record(value.item)
        if (item.type === 'agent_message') {
          this.lastMessage = text(item.text) || this.lastMessage
          return []
        }
        if (item.type === 'command_execution') {
          return [{ kind: 'progress', message: `ran ${brief(text(item.command), 120)}` }]
        }
        if (item.type === 'file_change') {
          return [{ kind: 'progress', message: 'changed files' }]
        }
        return []
      }
      case 'turn.completed': {
        this.completed = true
        const usage = record(value.usage)
        return [
          {
            kind: 'usage',
            inputTokens: count(usage.input_tokens),
            outputTokens: count(usage.output_tokens),
            costUsd: null
          }
        ]
      }
      case 'turn.failed':
        this.failure = text(record(value.error).message) || 'the turn failed'
        return []
      case 'error':
        this.failure = text(value.message) || this.failure
        return []
      default:
        return []
    }
  }

  end(exitCode: number | null, stderr: string) {
    if (this.failure && !this.completed) {
      return { ok: false as const, reason: brief(`codex: ${this.failure}`, 400) }
    }
    if (exitCode !== 0 || !this.completed) {
      return { ok: false as const, reason: exitReason('codex', exitCode, stderr) }
    }
    return { ok: true as const, summary: clip(this.lastMessage || 'Codex finished.') }
  }
}
