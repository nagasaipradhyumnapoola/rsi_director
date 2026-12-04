import {
  DirectorError,
  personRequired,
  type DirectorEngine,
  type ProposalState
} from '@director/core'
import type { Params } from '@director/protocol'
import { checkSecret, keyAccount, replayMission } from '@director/rsi'
import type { Session } from './handlers.js'
import { KEY_ROUTES, type Reasoner } from './reasoner.js'

export type ImprovementContext = {
  engine: DirectorEngine
  reasoner: Reasoner
  personAllowed: (session: Session, params: Params) => boolean
  mission: (params: Params) => { id: string }
}

const STATES: readonly ProposalState[] = ['open', 'accepted', 'dismissed']

/** The credential an API route's key is stored under. */
function keyRoute(params: Params): string {
  const route = params.str('route', 32)
  if (!(KEY_ROUTES as readonly string[]).includes(route)) {
    throw new DirectorError('invalid_argument', `Keys are for ${KEY_ROUTES.join(', ')}.`)
  }
  return keyAccount({ kind: route as (typeof KEY_ROUTES)[number], model: 'x' }) as string
}

/**
 * The self-improvement loop's requests. Reading is open to any client. Everything that changes
 * how Director works, or touches the reasoner's key, is a person's.
 */
export function improvementHandlers(ctx: ImprovementContext) {
  const { engine, reasoner } = ctx
  const ledger = engine.improvement
  const asPerson = (session: Session, params: Params, what: string): string => {
    if (!ctx.personAllowed(session, params)) {
      throw personRequired(what)
    }
    return session.channel === 'person' ? 'person:desktop' : 'person:terminal'
  }
  return {
    'reasoner.status': async () => ({
      config: ledger.reasonerConfig(),
      spentTodayUsd: ledger.spentToday(),
      keys: await reasoner.keys(),
      activePolicy: ledger.activePolicy().id,
      openProposals: ledger.listProposals('open').length
    }),
    'reasoner.configure': (params: Params, session: Session) =>
      ledger.configureReasoner(
        params.optRecord('config') ?? {},
        asPerson(session, params, "change the reasoner's settings")
      ),
    'reasoner.setKey': async (params: Params, session: Session) => {
      asPerson(session, params, "set the reasoner's key")
      const account = keyRoute(params)
      let key: string
      try {
        key = checkSecret(params.str('key', 1_024))
      } catch (error) {
        throw new DirectorError('invalid_argument', (error as Error).message)
      }
      await reasoner.credentials.set(account, key)
      return { stored: true }
    },
    'reasoner.clearKey': async (params: Params, session: Session) => {
      asPerson(session, params, "remove the reasoner's key")
      await reasoner.credentials.remove(keyRoute(params))
      return { cleared: true }
    },
    'reasoner.review': (params: Params, session: Session) => {
      asPerson(session, params, 'ask the reasoner now')
      return reasoner.review(ctx.mission(params).id)
    },
    'reasoner.runs': (params: Params) => ledger.listRuns(params.optInt('limit', 1, 500)),
    'proposal.list': (params: Params) => {
      const state = params.optStr('state', 16)
      if (state && !STATES.includes(state as ProposalState)) {
        throw new DirectorError('invalid_argument', `States are ${STATES.join(', ')}.`)
      }
      return ledger.listProposals(state as ProposalState | undefined)
    },
    'proposal.accept': (params: Params, session: Session) =>
      ledger.acceptProposal(params.str('id', 64), asPerson(session, params, 'accept a proposal')),
    'proposal.dismiss': (params: Params, session: Session) =>
      ledger.dismissProposal(params.str('id', 64), asPerson(session, params, 'dismiss a proposal')),
    'policy.list': () => ledger.listPolicies(),
    'policy.show': (params: Params) => ledger.getPolicy(params.str('id', 16)),
    'policy.candidate': (params: Params, session: Session) => {
      const by = asPerson(session, params, 'make a policy candidate')
      return ledger.createCandidate(
        params.optStr('parent', 16) ?? ledger.activePolicy().id,
        params.optRecord('patch') ?? {},
        params.str('note', 500),
        by
      )
    },
    'policy.promote': (params: Params, session: Session) =>
      ledger.promote(params.str('id', 16), asPerson(session, params, 'promote a policy')),
    'policy.rollback': (params: Params, session: Session) => {
      const by = asPerson(session, params, 'roll a policy back')
      const to = params.optStr('to', 16) ?? ledger.activePolicy().parent
      if (!to) {
        throw new DirectorError(
          'conflict',
          'The active policy is the first; there is nothing to roll back to.'
        )
      }
      return ledger.promote(to, by)
    },
    'policy.replay': (params: Params) =>
      replayMission(engine, ctx.mission(params).id, params.str('id', 16)),
    'policy.stats': () => ledger.stats()
  }
}
