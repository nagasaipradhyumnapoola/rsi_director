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

/** Modes that let Claude Code edit files without asking; anything wider is the person's call. */
const PERMISSION_MODES = new Set(['acceptEdits', 'auto'])

/** Claude Code in print mode, reading its stream-json events. */
export class ClaudeCodeProvider extends CliAgentProvider {
  readonly name = 'claude-code'
  protected readonly program = 'claude'

  protected launch(
    request: DispatchRequest,
    prompt: string,
    _workspace: Workspace,
    options: AgentOptions
  ): Launch {
    const mode = request.providerOptions.permissionMode ?? 'acceptEdits'
    if (typeof mode !== 'string' || !PERMISSION_MODES.has(mode)) {
      throw new Error(
        `providerOptions.permissionMode must be one of ${[...PERMISSION_MODES].join(', ')}.`
      )
    }
    return {
      args: [
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--no-session-persistence',
        '--permission-mode',
        mode,
        ...(options.model ? ['--model', options.model] : [])
      ],
      input: prompt
    }
  }

  protected parser(): AgentParser {
    return new ClaudeParser()
  }
}

class ClaudeParser implements AgentParser {
  private result: Record<string, unknown> | null = null

  line(value: Record<string, unknown>): Parsed[] {
    if (value.type === 'system' && value.subtype === 'init') {
      return [{ kind: 'progress', message: `session started on ${text(value.model) || 'Claude'}` }]
    }
    if (value.type === 'assistant') {
      const content = record(value.message).content
      return (Array.isArray(content) ? content : []).flatMap((block): Parsed[] => {
        const item = record(block)
        return item.type === 'tool_use'
          ? [{ kind: 'progress', message: `tool ${brief(text(item.name), 60)}` }]
          : []
      })
    }
    if (value.type === 'result') {
      this.result = value
      const usage = record(value.usage)
      const cost = value.total_cost_usd
      return [
        {
          kind: 'usage',
          inputTokens:
            count(usage.input_tokens) +
            count(usage.cache_creation_input_tokens) +
            count(usage.cache_read_input_tokens),
          outputTokens: count(usage.output_tokens),
          costUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null
        }
      ]
    }
    return []
  }

  end(exitCode: number | null, stderr: string) {
    const result = this.result
    if (!result) {
      return { ok: false as const, reason: exitReason('claude', exitCode, stderr) }
    }
    const said = text(result.result).trim()
    if (result.is_error === true || result.subtype !== 'success') {
      return {
        ok: false as const,
        reason: brief(said || `claude stopped: ${text(result.subtype) || 'error'}`, 400)
      }
    }
    return { ok: true as const, summary: clip(said || 'Claude Code finished.') }
  }
}
