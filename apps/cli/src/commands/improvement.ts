import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PolicyVersion, Proposal } from '@director/core'
import { EXIT } from '../exit.js'
import { codeOf, need, print, UsageError, type Command } from './context.js'

const formatPolicy = (version: PolicyVersion): string =>
  [
    `${version.id}  ${version.state}${version.parent ? `  from ${version.parent}` : ''}  ${version.note}`,
    ...version.policy.notes.map((note) => `    note: ${note}`),
    ...Object.entries(version.policy.budget).map(([key, value]) => `    ${key}: ${value}`),
    `    packChars: ${version.policy.packChars}`
  ].join('\n')

const formatProposal = (proposal: Proposal): string =>
  `${proposal.id}  ${proposal.state.padEnd(9)} ${proposal.summary}\n    ${proposal.rationale}\n    patch: ${JSON.stringify(proposal.patch)}${proposal.policyVersion ? `\n    became ${proposal.policyVersion}` : ''}`

async function jsonFile(cwd: string, path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(resolve(cwd, path), 'utf8')) as unknown
  } catch (error) {
    throw new UsageError(`Could not read JSON from ${path}: ${(error as Error).message}`)
  }
}

/**
 * The reasoner: `reasoner` shows it; `reasoner set <file>` replaces its settings,
 * `reasoner key <route>` stores a key typed at a hidden prompt, `reasoner forget-key <route>`,
 * `reasoner review <mission>` and `reasoner runs`. Changes need a person.
 */
export const reasoner: Command = async (client, args, values, io) => {
  const [action = 'status', target] = args
  if (action === 'status') {
    const status = await client.call('reasoner.status', {})
    print(io, status, () => {
      const { config } = status
      const keys = Object.entries(status.keys)
        .map(([route, stored]) => `${route} ${stored ? 'stored' : 'none'}`)
        .join(', ')
      return [
        `Reasoner: ${config.enabled ? 'on' : 'off'}, ${config.route.kind} ${config.route.model}`,
        `Limits: $${config.perRunUsd} a run, $${config.dailyUsd} a day ($${status.spentTodayUsd.toFixed(4)} today), ${config.perRunOutputTokens} output tokens, ${config.digestChars} digest characters`,
        `Keys: ${keys}`,
        `Active policy: ${status.activePolicy}; open proposals: ${status.openProposals}`
      ].join('\n')
    })
    return EXIT.ok
  }
  if (action === 'runs') {
    const runs = await client.call('reasoner.runs', {})
    print(io, runs, () =>
      runs.length === 0
        ? 'The reasoner has not run yet.'
        : runs
            .map(
              (run) =>
                `${run.id}  ${run.state.padEnd(7)} ${run.missionId}  $${run.usd.toFixed(4)}  ${run.error ?? ''}`
            )
            .join('\n')
    )
    return EXIT.ok
  }
  const code = await codeOf(values, io)
  if (action === 'set') {
    const config = await client.call('reasoner.configure', {
      config: await jsonFile(io.cwd, need(args, 1, 'a JSON file of reasoner settings')),
      ...code
    })
    print(io, config, () => `Reasoner settings saved; it is ${config.enabled ? 'on' : 'off'}.`)
  } else if (action === 'key') {
    const route = need(args, 1, 'a route: anthropic, openai or openai-compatible')
    const key = (await io.readSecret(`Key for ${route} (not shown): `)).trim()
    if (!key) {
      throw new UsageError('No key was entered.')
    }
    await client.call('reasoner.setKey', { route, key, ...code })
    print(io, { stored: true }, () => `Stored the ${route} key in this machine's credential store.`)
  } else if (action === 'forget-key') {
    await client.call('reasoner.clearKey', { route: need(args, 1, 'a route'), ...code })
    print(io, { cleared: true }, () => 'Removed the key.')
  } else if (action === 'review') {
    const outcome = await client.call('reasoner.review', {
      mission: need(args, 1, 'a mission'),
      ...code
    })
    print(io, outcome, () => JSON.stringify(outcome, null, 2))
  } else {
    throw new UsageError(`Unknown reasoner action ${action}${target ? ` ${target}` : ''}.`)
  }
  return EXIT.ok
}

/** `proposals [--all]` lists open ones; `proposals accept|dismiss <id>` needs a person. */
export const proposals: Command = async (client, args, values, io) => {
  const [action = 'list'] = args
  if (action === 'list') {
    const list = await client.call('proposal.list', values.all === true ? {} : { state: 'open' })
    print(io, list, () =>
      list.length > 0 ? list.map(formatProposal).join('\n') : 'No open proposals.'
    )
    return EXIT.ok
  }
  if (action !== 'accept' && action !== 'dismiss') {
    throw new UsageError(`Unknown proposals action ${action}.`)
  }
  const proposal = await client.call(action === 'accept' ? 'proposal.accept' : 'proposal.dismiss', {
    id: need(args, 1, 'a proposal'),
    ...(await codeOf(values, io))
  })
  print(io, proposal, () => formatProposal(proposal))
  return EXIT.ok
}

/**
 * Policy versions: `policy` lists them; `policy show <id>`, `policy stats`,
 * `policy replay <mission> <id>`; a person runs `policy candidate <file> "<note>"`,
 * `policy promote <id>` and `policy rollback [<id>]`.
 */
export const policy: Command = async (client, args, values, io) => {
  const [action = 'list', first, second] = args
  if (action === 'list') {
    const versions = await client.call('policy.list', {})
    print(io, versions, () => versions.map(formatPolicy).join('\n'))
  } else if (action === 'show') {
    const version = await client.call('policy.show', { id: need(args, 1, 'a policy version') })
    print(io, version, () => formatPolicy(version))
  } else if (action === 'stats') {
    const stats = await client.call('policy.stats', {})
    print(io, stats, () =>
      stats
        .map(
          (row) =>
            `${row.policyVersion.padEnd(6)} missions ${row.missions}, verified ${row.verified}, failed ${row.failed}, cancelled ${row.cancelled}, $${row.usd}, ${row.turns} turns`
        )
        .join('\n')
    )
  } else if (action === 'replay') {
    const replay = await client.call('policy.replay', {
      mission: need(args, 1, 'a mission'),
      id: need(args, 2, 'a policy version')
    })
    print(io, replay, () => JSON.stringify(replay, null, 2))
  } else {
    const code = await codeOf(values, io)
    let version: PolicyVersion
    if (action === 'candidate') {
      version = await client.call('policy.candidate', {
        patch: await jsonFile(io.cwd, need(args, 1, 'a JSON file with the policy changes')),
        note: need(args, 2, 'a note saying why'),
        ...code
      })
    } else if (action === 'promote') {
      version = await client.call('policy.promote', {
        id: need(args, 1, 'a policy version'),
        ...code
      })
    } else if (action === 'rollback') {
      version = await client.call('policy.rollback', { ...(first ? { to: first } : {}), ...code })
    } else {
      throw new UsageError(`Unknown policy action ${action}${second ? ` ${second}` : ''}.`)
    }
    print(io, version, () => formatPolicy(version))
  }
  return EXIT.ok
}
