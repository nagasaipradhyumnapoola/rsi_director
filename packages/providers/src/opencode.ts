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
 * What OpenCode may do in a Director run. Its defaults allow every tool, shell and web included,
 * with no sandbox, so Director denies everything and then allows reading and editing files.
 * OpenCode applies rules in order and the last match wins; these come after its built-in ones.
 * Folders outside the checkout fall under the catch-all deny, and `.env` files stay unreadable as
 * OpenCode's own defaults intend. Denied rather than asked: a run has no person to ask.
 */
const PERMISSIONS = {
  '*': 'deny',
  read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' },
  edit: 'allow',
  glob: 'allow',
  grep: 'allow',
  list: 'allow',
  todowrite: 'allow'
}

/**
 * The config a run starts with. The rules go on the build agent too, since an agent's own
 * permissions come after the global ones.
 */
export const OPENCODE_CONFIG = JSON.stringify({
  permission: PERMISSIONS,
  agent: { build: { permission: PERMISSIONS } }
})

/**
 * OpenCode's run command, reading its JSON events. The prompt goes over stdin and the config
 * above through OPENCODE_CONFIG_CONTENT. Config, plugins and agents from the checkout are not
 * loaded at all, since the repository is not something Director trusts to set its own limits.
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
      env: {
        OPENCODE_CONFIG_CONTENT: OPENCODE_CONFIG,
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_DISABLE_AUTOUPDATE: '1'
      }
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
