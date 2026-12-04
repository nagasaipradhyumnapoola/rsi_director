import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { Evaluator } from '@director/core'
import { EXIT } from '../exit.js'
import { codeOf, need, print, UsageError, type Command } from './context.js'

function formatEvaluator(evaluator: Evaluator): string {
  return [
    `Evaluator v${evaluator.version}, set by ${evaluator.updatedBy} at ${evaluator.updatedAt}`,
    ...evaluator.checks.map(
      (check) =>
        `  ${check.required ? 'required' : 'check   '} ${check.name}: ${check.program} ${check.args.join(' ')}`
    ),
    `Protected: ${evaluator.protectedPaths.join(', ') || 'nothing'}`,
    `Sensitive fields: ${evaluator.sensitiveFields.join(', ') || 'none beyond the built-in list'}`
  ].join('\n')
}

/** `evaluator <project>` shows it; `evaluator set <project> <file>` replaces it (a person only). */
export const evaluator: Command = async (client, args, values, io) => {
  if (args[0] === 'set') {
    const file = need(args, 2, 'a JSON file with checks, protectedPaths and sensitiveFields')
    const path = isAbsolute(file) ? file : resolve(io.cwd, file)
    let config: unknown
    try {
      config = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      throw new UsageError(`Could not read ${path}: ${(error as Error).message}`)
    }
    const saved = await client.call('evaluator.set', {
      project: need(args, 1, 'a project'),
      config: config as never,
      ...(await codeOf(values, io))
    })
    print(io, saved, () => formatEvaluator(saved))
    return EXIT.ok
  }
  const found = await client.call('evaluator.get', { project: need(args, 0, 'a project') })
  print(io, found, () =>
    found
      ? formatEvaluator(found)
      : 'No evaluator. Missions with real agents wait for verification until a person sets one.'
  )
  return EXIT.ok
}

export const verify: Command = async (client, args, _values, io) => {
  const mission = await client.call('mission.verify', { mission: need(args, 0, 'a mission ID') })
  print(io, mission, () => `Mission ${mission.id} is ${mission.state}; verification is queued.`)
  return EXIT.ok
}

export const exportEvidence: Command = async (client, args, values, io) => {
  const out = typeof values.out === 'string' ? resolve(io.cwd, values.out) : undefined
  const result = await client.call('mission.export', {
    mission: need(args, 0, 'a mission ID'),
    ...(out ? { out } : {})
  })
  print(io, result, () =>
    [
      `Exported to ${result.path} (secrets and sensitive fields redacted)`,
      ...result.files.map((file) => `  ${file.sha256}  ${file.name}`)
    ].join('\n')
  )
  return EXIT.ok
}
