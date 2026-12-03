import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Handoff, TaskSpec, Verdict } from './contract.js'
import { DirectorDb, manualClock } from './db.js'
import type { DispatchRequest } from './dispatch-contract.js'
import { DirectorEngine } from './engine.js'
import type { NewMission } from './missions.js'

export const REPO = join(tmpdir(), 'director-core-fixture-repo')

export function task(key: string, dependsOn: string[] = [], writeScope = [`src/${key}`]): TaskSpec {
  return { key, title: `Task ${key}`, spec: `Do ${key}.`, dependsOn, writeScope }
}

export function setup(path = ':memory:') {
  const clock = manualClock()
  const db = new DirectorDb(path, clock)
  const engine = new DirectorEngine(db)
  engine.registerProject(REPO, 'fixture')
  return { db, engine, clock }
}

export function mission(
  engine: DirectorEngine,
  tasks: TaskSpec[],
  overrides: Partial<NewMission> = {}
) {
  return engine.createMission({
    project: 'fixture',
    goal: 'Ship the fixture',
    tasks,
    provider: 'scripted',
    policyVersion: 'policy-test',
    startCommit: 'abc1234',
    ...overrides
  })
}

export const handoff = (unresolved: string[] = []): Handoff => ({
  summary: 'done',
  candidateVersion: 'c0ffee1',
  changedPaths: ['src/a.ts'],
  checksRun: [],
  unresolved
})

/** Claims the next task and sends it, as the service would. */
export function claimAndSend(engine: DirectorEngine, missionId: string): DispatchRequest {
  const claim = engine.claimNext(missionId)
  if (claim.kind !== 'claimed') {
    throw new Error(`expected a claim, got ${claim.kind}: ${claim.reason}`)
  }
  const ticket = engine.beginSend(claim.request.operationId)
  if (!ticket.send) {
    throw new Error(`expected to send: ${ticket.reason}`)
  }
  engine.recordReceipt(claim.request.operationId, { providerRef: 'run-1' })
  return claim.request
}

/** Plays a provider run to completion. */
export function complete(
  engine: DirectorEngine,
  operationId: string,
  costUsd: number | null = 0.1
) {
  engine.ingestEvent({ operationId, eventId: 'e1', kind: 'started' })
  engine.ingestEvent({
    operationId,
    eventId: 'e2',
    kind: 'usage',
    inputTokens: 100,
    outputTokens: 50,
    costUsd
  })
  engine.ingestEvent({ operationId, eventId: 'e3', kind: 'completed', handoff: handoff() })
}

export const pass: Verdict = {
  passed: true,
  newFailures: [],
  baselineFailures: [],
  checksRun: ['test'],
  evaluator: 'test',
  candidateVersion: 'c0ffee1'
}
export const fail: Verdict = { ...pass, passed: false, newFailures: ['test'] }
