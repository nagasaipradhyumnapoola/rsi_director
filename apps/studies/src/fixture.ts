import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The seeded pause-loss fixture: a small job queue whose pause drops the jobs waiting in it and
 * any that arrive while paused. Its check fails until both are fixed, so a half fix stays red.
 */
export const BUGGY_QUEUE = `class Queue {
  constructor() {
    this.waiting = []
    this.done = []
    this.paused = false
  }
  push(job) {
    if (this.paused) {
      return
    }
    this.waiting.push(job)
    this.drain()
  }
  pause() {
    this.paused = true
    this.waiting = []
  }
  resume() {
    this.paused = false
    this.drain()
  }
  drain() {
    while (!this.paused && this.waiting.length > 0) {
      this.done.push(this.waiting.shift())
    }
  }
}
module.exports = { Queue }
`

/** Both parts fixed: pausing keeps what waits, and jobs pushed while paused wait too. */
export const FIXED_QUEUE = BUGGY_QUEUE.replace(
  '    if (this.paused) {\n      return\n    }\n',
  ''
).replace('    this.paused = true\n    this.waiting = []\n', '    this.paused = true\n')

/** Only the obvious half: pausing keeps what waits, but jobs pushed while paused still vanish. */
export const HALF_FIXED_QUEUE = BUGGY_QUEUE.replace(
  '    this.paused = true\n    this.waiting = []\n',
  '    this.paused = true\n'
)

export const CHECK = `const { Queue } = require('./queue.cjs')
const queue = new Queue()
queue.push(1)
queue.pause()
queue.push(2)
queue.push(3)
queue.resume()
queue.push(4)
const got = JSON.stringify(queue.done)
if (got !== '[1,2,3,4]') {
  console.error('jobs were lost across a pause: got ' + got)
  process.exit(1)
}
console.log('no jobs lost')
`

export const FIXTURE_EVALUATOR = {
  checks: [
    {
      name: 'pause-keeps-jobs',
      program: process.execPath,
      args: ['check.cjs'],
      timeoutMinutes: 1,
      required: true
    }
  ],
  protectedPaths: ['check.cjs'],
  sensitiveFields: []
}

/** Writes the fixture as a fresh git repository at `dir`, with the bug committed. */
export function createFixture(dir: string): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'queue.cjs'), BUGGY_QUEUE)
  writeFileSync(join(dir, 'check.cjs'), CHECK)
  writeFileSync(join(dir, 'README.md'), '# Queue\n\nRun `node check.cjs`.\n')
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
  git('add', '.')
  git(
    '-c',
    'user.name=Director fixture',
    '-c',
    'user.email=fixture@localhost',
    'commit',
    '-q',
    '-m',
    'Seed the pause-loss bug'
  )
  return dir
}
