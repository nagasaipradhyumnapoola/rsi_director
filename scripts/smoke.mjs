// Runs the built director command end to end against a real background service, in a throwaway
// profile: add a project, run a scripted mission to verified, stop the service.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../apps/cli/dist/main.js', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'director-smoke-'))
const profile = join(dir, 'profile')
const repo = join(dir, 'repo')
mkdirSync(repo)
spawnSync('git', ['init', '-q', repo])
const env = { ...process.env, DIRECTOR_HOME: profile }

function director(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    env,
    encoding: 'utf8',
    timeout: 60_000
  })
  process.stdout.write(`$ director ${args.join(' ')}\n${result.stdout}${result.stderr}`)
  return result
}

function check(condition, message) {
  if (!condition) {
    throw new Error(`smoke failed: ${message}`)
  }
}

try {
  check(director('project', 'add', repo, '--name', 'smoke').status === 0, 'project add')
  const plan = join(dir, 'plan.json')
  writeFileSync(
    plan,
    JSON.stringify({
      tasks: [
        { key: 'one', title: 'First step', writeScope: ['one'] },
        { key: 'two', title: 'Second step', dependsOn: ['one'], writeScope: ['two'] }
      ],
      providerOptions: { delayMs: 5, tasks: { one: [{ outcome: 'fail' }, {}] } }
    })
  )
  const run = director('start', 'smoke', 'Smoke test', '--plan', plan, '--follow')
  check(run.status === 0 && run.stdout.includes('the mission is verified'), 'mission verified')
  const status = director('service', 'status', '--json')
  check(status.status === 0 && JSON.parse(status.stdout).activeMissions === 0, 'service status')
  check(director('service', 'stop').status === 0, 'service stop')
  const gone = async (tries) => {
    if (!existsSync(join(profile, 'directord.json')) || tries === 0) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    await gone(tries - 1)
  }
  await gone(100)
  check(!existsSync(join(profile, 'directord.json')), 'the service removed its file on stop')
  console.log('smoke passed')
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
