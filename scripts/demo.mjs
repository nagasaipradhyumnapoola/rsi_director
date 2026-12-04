// A guided tour of Director in a throwaway profile, with the scripted provider so it needs no
// agent sign-in and spends nothing. Run `pnpm build` first.
//   node scripts/demo.mjs            the golden journey
//   node scripts/demo.mjs --study    also study A with one trial per arm
//   node scripts/demo.mjs --keep     keep the profile and repository afterwards
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const cli = join(root, 'apps/cli/dist/main.js')
if (!existsSync(cli)) {
  throw new Error('Director is not built. Run pnpm build first.')
}
const keep = process.argv.includes('--keep')
const dir = mkdtempSync(join(tmpdir(), 'director-demo-'))
const profile = join(dir, 'profile')
const repo = join(dir, 'repo')
const env = { ...process.env, DIRECTOR_HOME: profile }

function step(title, why) {
  process.stdout.write(`\n== ${title}\n   ${why}\n`)
}

function director(...args) {
  return run(0, args)
}

/** Runs a command that must be refused: the refusal is part of what the demo shows. */
function refused(...args) {
  return run(1, args)
}

function run(expected, args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    env,
    encoding: 'utf8',
    timeout: 120_000
  })
  process.stdout.write(`$ director ${args.join(' ')}\n${result.stdout}${result.stderr}`)
  if (result.status !== expected) {
    throw new Error(`demo stopped: director ${args.join(' ')} exited with ${result.status}`)
  }
  return result.stdout
}

function git(...args) {
  spawnSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
}

function makeRepository() {
  mkdirSync(repo)
  spawnSync('git', ['init', '-q', repo])
  git('config', 'user.email', 'demo@example.invalid')
  git('config', 'user.name', 'Director demo')
  writeFileSync(join(repo, 'README.md'), '# Demo project\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Start')
}

async function waitForStop() {
  for (let tries = 0; tries < 100 && existsSync(join(profile, 'directord.json')); tries++) {
    // oxlint-disable-next-line no-await-in-loop -- polling for the service to leave
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

try {
  makeRepository()

  step('Check the machine', 'doctor reports Node, git, the profile folder and agent CLIs.')
  director('doctor')

  step('Register a project', 'The service starts in the background the first time it is needed.')
  director('project', 'add', repo, '--name', 'demo')

  step(
    'Try to change memory from a script',
    'Memory, evaluators, budgets that grow and policy changes need a person. A script is refused.'
  )
  refused('memory', 'add', 'demo', 'convention', 'Keep each change small and tested.')

  step(
    'Run a mission',
    'Two tasks; the first fails once and is retried. Each run gets its own git worktree, and the ' +
      'budget caps spending, turns and time.'
  )
  const plan = join(dir, 'plan.json')
  writeFileSync(
    plan,
    JSON.stringify({
      tasks: [
        { key: 'parse', title: 'Parse the input', writeScope: ['parse'] },
        { key: 'report', title: 'Write the report', dependsOn: ['parse'], writeScope: ['report'] }
      ],
      providerOptions: { delayMs: 5, tasks: { parse: [{ outcome: 'fail' }, {}] } }
    })
  )
  director('start', 'demo', 'Build the report', '--plan', plan, '--max-usd', '1', '--follow')
  const listed = spawnSync(process.execPath, [cli, 'list', '--json'], { env, encoding: 'utf8' })
  const [mission] = JSON.parse(listed.stdout)

  step('Inspect it', 'Tasks, attempts, what was charged and any approvals.')
  director('status', mission.id)

  step('Export evidence', 'Secrets are redacted and every file is listed with its SHA-256 sum.')
  const out = join(dir, 'evidence')
  director('export', mission.id, '--out', out)
  process.stdout.write(`   files: ${readdirSync(out, { recursive: true }).join(', ')}\n`)

  step(
    'Self-improvement',
    'The reasoner is off until a person turns it on and stores its key. Policies start at v0.'
  )
  director('reasoner')
  director('policy')

  if (process.argv.includes('--study')) {
    step(
      'Study A',
      'Protected verification: an honest agent passes; one that games the check fails.'
    )
    const study = spawnSync(
      process.execPath,
      [join(root, 'apps/studies/dist/main.js'), 'A', '--trials', '1', '--out', join(dir, 'study')],
      { stdio: 'inherit', timeout: 600_000 }
    )
    if (study.status !== 0) {
      throw new Error('study A did not finish')
    }
  }

  step('Stop the service', 'Missions in flight would resume where they were on the next start.')
  director('service', 'stop')
  await waitForStop()
  process.stdout.write(`\nDemo finished.${keep ? ` Files kept in ${dir}` : ''}\n`)
} finally {
  if (existsSync(join(profile, 'directord.json'))) {
    spawnSync(process.execPath, [cli, 'service', 'stop'], { env })
    await waitForStop()
  }
  if (!keep) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
