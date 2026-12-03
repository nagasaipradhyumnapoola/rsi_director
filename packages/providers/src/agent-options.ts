/** Settings every CLI agent reads from a mission's provider options. Unknown keys are ignored. */
export type AgentOptions = {
  model: string | null
  timeoutMs: number
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/
const DEFAULT_MINUTES = 60
const MAX_MINUTES = 8 * 60

export class AgentOptionError extends Error {}

export function agentOptions(options: Record<string, unknown>): AgentOptions {
  const { model, timeoutMinutes } = options
  if (model !== undefined && (typeof model !== 'string' || !MODEL.test(model))) {
    throw new AgentOptionError('providerOptions.model must be a plain model name.')
  }
  if (
    timeoutMinutes !== undefined &&
    (typeof timeoutMinutes !== 'number' ||
      !Number.isInteger(timeoutMinutes) ||
      timeoutMinutes < 1 ||
      timeoutMinutes > MAX_MINUTES)
  ) {
    throw new AgentOptionError(`providerOptions.timeoutMinutes must be 1 to ${MAX_MINUTES}.`)
  }
  return {
    model: typeof model === 'string' ? model : null,
    timeoutMs: Number(timeoutMinutes ?? DEFAULT_MINUTES) * 60_000
  }
}
