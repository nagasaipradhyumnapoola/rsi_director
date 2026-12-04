import type { DirectorEngine, Proposal, ReasonerConfig, ReasonerRun } from '@director/core'
import { buildDigest, digestHash } from './digest.js'
import { parseProposals, SYSTEM_PROMPT, userPrompt } from './prompt.js'
import { callRoute, type ReasonerReply, type RouteDeps } from './routes.js'

export type ReasonerOutcome =
  { skipped: string } | { run: ReasonerRun; proposals: Proposal[]; rejected: string[] }

/** Dollars a reply cost: what the route reported, else tokens at the configured prices. */
export function replyCost(config: ReasonerConfig, reply: ReasonerReply): number | null {
  if (reply.usdReported !== null) {
    return reply.usdReported
  }
  const { usdPerMillionInput: input, usdPerMillionOutput: output } = config.route
  if (input === undefined || output === undefined) {
    return null
  }
  return (reply.inputTokens * input + reply.outputTokens * output) / 1_000_000
}

/**
 * One reasoner pass over a settled mission. It reserves its limit before calling, never sends the
 * same digest twice, and only ever stores proposals: no policy changes until a person says so.
 */
export async function reviewMission(
  engine: DirectorEngine,
  missionId: string,
  deps: RouteDeps
): Promise<ReasonerOutcome> {
  const ledger = engine.improvement
  const config = ledger.reasonerConfig()
  if (!config.enabled) {
    return { skipped: 'the reasoner is off' }
  }
  const detail = engine.missionDetail(missionId)
  const policy = ledger.activePolicy()
  const digest = buildDigest(detail, engine.events(missionId, 0, 2_000), policy, config.digestChars)
  const begun = ledger.beginRun(missionId, digestHash(policy.id, digest), config)
  if ('skipped' in begun) {
    return begun
  }
  const { run } = begun
  let reply: ReasonerReply
  try {
    reply = await callRoute(
      config.route,
      {
        system: SYSTEM_PROMPT,
        prompt: userPrompt(digest),
        maxOutputTokens: config.perRunOutputTokens
      },
      deps
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      run: ledger.finishRun(run.id, { inputTokens: 0, outputTokens: 0, usd: null, error: message }),
      proposals: [],
      rejected: []
    }
  }
  const usage = {
    inputTokens: reply.inputTokens,
    outputTokens: reply.outputTokens,
    usd: replyCost(config, reply)
  }
  const proposals: Proposal[] = []
  const rejected: string[] = []
  try {
    for (const raw of parseProposals(reply.text)) {
      try {
        proposals.push(ledger.addProposal(run.id, missionId, raw))
      } catch (error) {
        rejected.push(error instanceof Error ? error.message : String(error))
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { run: ledger.finishRun(run.id, { ...usage, error: message }), proposals, rejected }
  }
  return { run: ledger.finishRun(run.id, usage), proposals, rejected }
}
