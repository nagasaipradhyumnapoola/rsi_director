#!/usr/bin/env node
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const USAGE = `Usage: pnpm study <A|B|C|D|all> [--trials <n>] [--out <folder>] [--live claude-code|codex|opencode] [--model <name>]

Runs a study against the real service in a throwaway profile and fixture repository. Without
--live a synthetic agent stands in and results are labelled synthetic; with --live a real agent
CLI runs, using its own sign-in and spending real money.`

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      trials: { type: 'string', default: '3' },
      out: { type: 'string' },
      live: { type: 'string' },
      model: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false }
    }
  })
  if (values.help || positionals.length !== 1) {
    process.stdout.write(`${USAGE}\n`)
    return values.help ? 0 : 2
  }
  const { runStudy } = await import('./report.js')
  const { STUDY_IDS } = await import('./studies.js')
  const which = positionals[0]?.toUpperCase()
  const ids = which === 'ALL' ? [...STUDY_IDS] : STUDY_IDS.filter((id) => id === which)
  if (ids.length === 0) {
    process.stderr.write(`No study ${positionals[0]}. ${USAGE}\n`)
    return 2
  }
  const live = values.live as 'claude-code' | 'codex' | 'opencode' | undefined
  if (live && !['claude-code', 'codex', 'opencode'].includes(live)) {
    process.stderr.write(`--live takes claude-code, codex or opencode.\n`)
    return 2
  }
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1 || trials > 50) {
    process.stderr.write('--trials takes a whole number from 1 to 50.\n')
    return 2
  }
  if (values.out && ids.length > 1) {
    // Each study writes its own new folder inside this one.
    mkdirSync(resolve(values.out), { recursive: true })
  }
  let failed = false
  for (const id of ids) {
    const out = values.out ? resolve(values.out, ids.length > 1 ? id : '.') : undefined
    // oxlint-disable-next-line no-await-in-loop -- studies run one after another
    const result = await runStudy(id, {
      trials,
      ...(out ? { out } : {}),
      ...(live ? { live } : {}),
      ...(values.model ? { model: values.model } : {})
    })
    process.stdout.write(`Study ${id} (${result.label})\n`)
    for (const row of result.summary) {
      process.stdout.write(
        `  ${row.arm.padEnd(22)} ${row.verified}/${row.missions} verified, as expected ${row.asExpected ?? 'n/a'}, mean turns ${row.meanTurns}, $${row.usd}\n`
      )
      failed ||= row.asExpected !== null && row.asExpected < 1
    }
    process.stdout.write(`  checks ${JSON.stringify(result.checks)}\n`)
    if (result.out) {
      process.stdout.write(`  wrote ${result.out}\n`)
    }
  }
  return failed ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(
      `study failed: ${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exit(1)
  }
)
