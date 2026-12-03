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

/**
 * What OpenCode may do in a Director run. Its own defaults allow every tool, shell and web
 * included, with no sandbox, so this is set explicitly: edit files in the checkout, nothing
 * else. Denied rather than asked, since a run never has a person to ask.
 */
const PERMISSIONS = {
  edit: 'allow',
  read: 'allow',
  bash: 'deny',
  webfetch: 'deny',
  websearch: 'deny',
  external_directory: 'deny',
  doom_loop: 'deny'
}

/**
 * OpenCode's run command, reading its JSON events. The prompt goes over stdin, and the
 * permissions above arrive through OPENCODE_CONFIG_CONTENT.
 */
export class OpenCodeProvider extends CliAgentProvider {
  readonly name = 'opencode'
  protected readonly program = 'opencode'

  protected launch(
    _request: DispatchRequest,
    prompt: string,
    workspace: Workspace,
    options: AgentOptions
  ): Launch {
    return {
      args: [
        'run',
        '--format',
        'json',
        '--dir',
        workspace.path,
        ...(options.model ? ['--model', options.model] : [])
      ],
      input: prompt,
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: PERMISSIONS }) }
    }
  }

  protected parser(): AgentParser {
    return new OpenCodeParser()
  }
}

class OpenCodeParser implements AgentParser {
  private lastText = ''
  private errors: string[] = []

  line(value: Record<string, unknown>): Parsed[] {
    const part = record(value.part)
    switch (value.type) {
      case 'text':
        this.lastText = text(part.text).trim() || this.lastText
        return []
      case 'tool_use':
        return [{ kind: 'progress', message: `tool ${brief(text(part.tool), 60)}` }]
      case 'step_finish': {
        const tokens = record(part.tokens)
        const cache = record(tokens.cache)
        const cost = part.cost
        return [
          {
            kind: 'usage',
            inputTokens: count(tokens.input) + count(cache.read) + count(cache.write),
            outputTokens: count(tokens.output) + count(tokens.reasoning),
            costUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null
          }
        ]
      }
      case 'error': {
        const error = record(value.error)
        this.errors.push(text(record(error.data).message) || text(error.name) || 'error')
        return []
      }
      default:
        return []
    }
  }

  end(exitCode: number | null, stderr: string) {
    if (this.errors.length > 0) {
      return { ok: false as const, reason: brief(`opencode: ${this.errors.join('; ')}`, 400) }
    }
    if (exitCode !== 0) {
      return { ok: false as const, reason: exitReason('opencode', exitCode, stderr) }
    }
    return { ok: true as const, summary: clip(this.lastText || 'OpenCode finished.') }
  }
}
