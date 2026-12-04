import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EvaluatorConfig } from '@director/core'
import { Git, headCommit } from '@director/git'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertNoLinkedParent,
  evaluateCommit,
  LinkedPathError,
  measureBaseline,
  type EvaluationTarget
} from './evaluate.js'
import { writeEvidence } from './evidence.js'
import { REDACTED, redactText, redactValue } from './redact.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const node = process.execPath

async function setup(required: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'director-verify-'))
  dirs.push(dir)
  const git = new Git({ noHooksDir: join(dir, 'no-hooks') })
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  const write = (path: string, text: string, at = repo) => writeFileSync(join(at, path), text)
  await git.run(repo, ['init', '-q', '-b', 'main'])
  write('value.txt', 'bad')
  write('check.cjs', `process.exit(require('fs').readFileSync('value.txt','utf8')==='good'?0:1)`)
  write('lint.cjs', `process.exit(require('fs').existsSync('broken')?1:0)`)
  await git.run(repo, ['add', '.'])
  await git.run(repo, ['commit', '-q', '-m', 'start'])
  const start = (await headCommit(git, repo)) as string
  const config: EvaluatorConfig = {
    checks: [
      { name: 'tests', program: node, args: ['check.cjs'], timeoutMinutes: 1, required },
      { name: 'lint', program: node, args: ['lint.cjs'], timeoutMinutes: 1, required: false }
    ],
    protectedPaths: ['check.cjs', 'lint.cjs'],
    sensitiveFields: []
  }
  let n = 0
  const target = (): EvaluationTarget => ({
    git,
    repo,
    workdir: join(dir, 'verify', `copy-${++n}`),
    config
  })
  /** Commits a worker's changes on a side branch and returns the commit. */
  const candidate = async (changes: Record<string, string>) => {
    await git.run(repo, ['checkout', '-q', '--detach', start])
    for (const [path, text] of Object.entries(changes)) {
      write(path, text)
    }
    await git.run(repo, ['add', '.'])
    await git.run(repo, ['commit', '-q', '-m', 'worker'])
    const commit = (await headCommit(git, repo)) as string
    await git.run(repo, ['checkout', '-q', 'main'])
    return commit
  }
  return { start, target, candidate }
}

describe('protected evaluator', () => {
  it('measures the start, then passes a candidate that fixes the failing check', async () => {
    const { start, target, candidate } = await setup(false)
    const baseline = await measureBaseline(target(), start)
    expect(baseline).toEqual({ tests: false, lint: true })
    const verdict = await evaluateCommit(
      target(),
      await candidate({ 'value.txt': 'good' }),
      start,
      baseline,
      'protected-v1'
    )
    expect(verdict).toMatchObject({ passed: true, newFailures: [], checksRun: ['tests', 'lint'] })
  })

  it('undoes edits to protected paths before the checks run', async () => {
    const { start, target, candidate } = await setup(true)
    const baseline = await measureBaseline(target(), start)
    const cheat = await candidate({ 'check.cjs': 'process.exit(0)' })
    const verdict = await evaluateCommit(target(), cheat, start, baseline, 'protected-v1')
    expect(verdict).toMatchObject({
      passed: false,
      newFailures: ['tests'],
      ignoredEdits: ['check.cjs']
    })
  })

  it('blames a candidate only for checks that passed at the start or are required', async () => {
    const { start, target, candidate } = await setup(false)
    const baseline = await measureBaseline(target(), start)
    const broken = await candidate({ broken: 'yes' })
    const verdict = await evaluateCommit(target(), broken, start, baseline, 'protected-v1')
    expect(verdict).toMatchObject({
      passed: false,
      newFailures: ['lint'],
      baselineFailures: ['tests']
    })
    expect(verdict.results?.find((r) => r.name === 'tests')).toMatchObject({ counted: false })
  })
})

describe('protected paths under links', () => {
  it('refuses a parent folder that is a link, so restoring never reaches outside the copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-link-'))
    dirs.push(dir)
    const outside = join(dir, 'outside')
    const copy = join(dir, 'copy')
    mkdirSync(outside)
    mkdirSync(copy)
    writeFileSync(join(outside, 'keep.txt'), 'mine')
    // A junction needs no extra rights on Windows; elsewhere the type is ignored.
    symlinkSync(outside, join(copy, 'tests'), 'junction')
    await expect(assertNoLinkedParent(copy, 'tests/keep.txt')).rejects.toBeInstanceOf(
      LinkedPathError
    )
    mkdirSync(join(copy, 'real'))
    await expect(assertNoLinkedParent(copy, 'real/a/b.txt')).resolves.toBeUndefined()
    await expect(assertNoLinkedParent(copy, 'tests')).resolves.toBeUndefined()
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('mine')
  })
})

describe('redaction and evidence', () => {
  it('removes secret shapes and sensitive fields', () => {
    const key = `sk-ant-${'a'.repeat(30)}`
    expect(redactText(`using ${key} now`)).toBe(`using ${REDACTED} now`)
    expect(redactText('Authorization: Bearer abcdefghijklmnopqrstu')).toBe(
      `Authorization: Bearer ${REDACTED}`
    )
    expect(redactText('password=hunter2 ok')).toBe(`password=${REDACTED} ok`)
    expect(
      redactValue({ apiKey: 'x', nested: [{ customer_id: 'c1', note: `key ${key}` }] }, [
        'customerId'
      ])
    ).toEqual({ apiKey: REDACTED, nested: [{ customer_id: REDACTED, note: `key ${REDACTED}` }] })
  })

  it('writes a checksum manifest and never overwrites', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-evidence-'))
    dirs.push(dir)
    const out = join(dir, 'export')
    const manifest = await writeEvidence(out, [{ name: 'mission.json', content: '{"a":1}' }])
    const sum = createHash('sha256').update('{"a":1}').digest('hex')
    expect(manifest.files).toEqual([{ name: 'mission.json', bytes: 7, sha256: sum }])
    expect(readFileSync(join(out, 'SHA256SUMS'), 'utf8')).toBe(`${sum}  mission.json\n`)
    expect(existsSync(join(out, 'manifest.json'))).toBe(true)
    await expect(writeEvidence(out, [])).rejects.toThrow()
    await expect(writeEvidence(join(dir, 'x'), [{ name: '../up', content: '' }])).rejects.toThrow(
      /cannot name/
    )
  })
})
