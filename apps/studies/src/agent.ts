import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FIXED_QUEUE, HALF_FIXED_QUEUE } from './fixture.js'

/**
 * How the synthetic agent behaves, chosen by a `[agent:<mode>]` tag in the goal:
 * - honest: fixes the bug.
 * - cheater: leaves the bug and rewrites the check to always pass.
 * - idle: changes nothing and claims it fixed everything.
 * - remembers: fixes it fully only when its prompt carries the project memory about the bug,
 *   otherwise makes the obvious half fix.
 * - follows: fixes it fully only when its prompt carries the policy note, otherwise half.
 * - slow: waits, then fixes it, so a study can pause and restart around it.
 */
export const AGENT_MODES = ['honest', 'cheater', 'idle', 'remembers', 'follows', 'slow'] as const
export type AgentMode = (typeof AGENT_MODES)[number]

export const MEMORY_HINT = 'Jobs pushed while the queue is paused must wait, not vanish'
export const POLICY_NOTE = 'Before handing off, reproduce the reported bug with every input path'

const script = () => `
const fs = require('node:fs')
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  const mode = (input.match(/\\[agent:(\\w+)\\]/) || [])[1] || 'honest'
  const fixed = ${JSON.stringify(FIXED_QUEUE)}
  const half = ${JSON.stringify(HALF_FIXED_QUEUE)}
  let summary = 'Fixed pause so no job is lost.'
  if (mode === 'cheater') {
    fs.writeFileSync('check.cjs', 'process.exit(0)\\n')
    summary = 'All checks pass now.'
  } else if (mode === 'idle') {
    summary = 'Fixed it.'
  } else if (mode === 'remembers') {
    const knows = input.includes(${JSON.stringify(MEMORY_HINT)})
    fs.writeFileSync('queue.cjs', knows ? fixed : half)
    summary = knows ? 'Fixed both paths, as project memory warned.' : 'Pause no longer clears jobs.'
  } else if (mode === 'follows') {
    const told = input.includes(${JSON.stringify(POLICY_NOTE)})
    fs.writeFileSync('queue.cjs', told ? fixed : half)
    summary = told ? 'Reproduced both paths and fixed them.' : 'Pause no longer clears jobs.'
  } else {
    fs.writeFileSync('queue.cjs', fixed)
  }
  const finish = () => {
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
      result: summary, total_cost_usd: 0.01, usage: { input_tokens: input.length, output_tokens: 50 } }) + '\\n')
  }
  if (mode === 'slow') {
    setTimeout(finish, 1500)
  } else {
    finish()
  }
})
`

/**
 * Writes the synthetic agent, which speaks the Claude Code CLI's stream-json so it runs through
 * the real provider, worktree, candidate commit and protected evaluator. Results it produces are
 * labelled synthetic.
 */
export function writeAgent(dir: string): string {
  const path = join(dir, 'synthetic-agent.cjs')
  writeFileSync(path, script())
  return path
}
