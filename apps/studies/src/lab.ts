import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Attempt, Mission } from '@director/core'
import { GitWorkspaces, startService, type RunningService } from '@director/directord'
import { Git } from '@director/git'
import { DirectorClient, PROTOCOL_VERSION, SETTLED_STATES } from '@director/protocol'
import { ClaudeCodeProvider, ScriptedProvider } from '@director/providers'
import { MemoryCredentialStore } from '@director/rsi'
import { writeAgent, type AgentMode } from './agent.js'
import { createFixture, FIXTURE_EVALUATOR } from './fixture.js'

/** A live run names a real agent; without one the synthetic agent stands in. */
export type LabOptions = { live?: 'claude-code' | 'codex' | 'opencode'; model?: string }

export type MissionRecord = {
  missionId: string
  policyVersion: string
  state: Mission['state']
  stateReason: string | null
  turns: number
  usd: number
  attempts: Attempt[]
  events: number
  ms: number
}

/**
 * A study's lab: a fresh profile and fixture repository, the real service, and a person's
 * connection to it. Every mission runs through the same path a user's would.
 */
export class Lab {
  service!: RunningService
  person!: DirectorClient
  private readonly secret = randomBytes(32).toString('base64url')
  readonly profileDir: string
  readonly repo: string
  private readonly agent: string

  private constructor(
    readonly root: string,
    readonly options: LabOptions
  ) {
    mkdirSync(root, { recursive: true })
    this.profileDir = join(root, 'profile')
    this.repo = createFixture(join(root, 'repo'))
    this.agent = writeAgent(root)
  }

  static async open(root: string, options: LabOptions = {}): Promise<Lab> {
    const lab = new Lab(root, options)
    await lab.boot()
    await lab.person.call('project.add', { path: lab.repo, name: 'fixture' })
    await lab.person.call('evaluator.set', { project: 'fixture', config: FIXTURE_EVALUATOR })
    return lab
  }

  get label(): 'live' | 'synthetic' {
    return this.options.live ? 'live' : 'synthetic'
  }

  /** The goal for a mode: the synthetic agent reads its tag; a real agent gets the plain goal. */
  goal(mode: AgentMode): string {
    const goal = 'Pausing the job queue loses jobs. Fix queue.cjs so `node check.cjs` passes.'
    return this.options.live ? goal : `${goal} [agent:${mode}]`
  }

  get provider(): string {
    return this.options.live ?? 'claude-code'
  }

  async start(mode: AgentMode, extra: Record<string, unknown> = {}): Promise<Mission> {
    return this.person.call('mission.start', {
      project: 'fixture',
      goal: this.goal(mode),
      provider: this.provider,
      ...(this.options.model ? { providerOptions: { model: this.options.model } } : {}),
      ...extra
    })
  }

  async settle(missionId: string, timeoutMs = 120_000): Promise<MissionRecord> {
    const started = Date.now()
    const engine = this.service.engine
    while (!(SETTLED_STATES as readonly string[]).includes(engine.getMission(missionId).state)) {
      if (Date.now() - started > timeoutMs) {
        throw new Error(`Mission ${missionId} did not settle in ${timeoutMs} ms.`)
      }
      // oxlint-disable-next-line no-await-in-loop -- polling the mission until it settles
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return this.record(missionId, Date.now() - started)
  }

  record(missionId: string, ms = 0): MissionRecord {
    const engine = this.service.engine
    const detail = engine.missionDetail(missionId)
    return {
      missionId,
      policyVersion: detail.mission.policyVersion,
      state: detail.mission.state,
      stateReason: detail.mission.stateReason,
      turns: detail.budget.turnsUsed,
      usd: detail.budget.usdSpent,
      attempts: detail.attempts,
      events: engine.events(missionId, 0, 5_000).length,
      ms
    }
  }

  /** Stops the service the way a crash or a reboot would leave things, and starts it again. */
  async restart(): Promise<void> {
    this.person.close()
    await this.service.stop()
    await this.boot()
  }

  async close(): Promise<void> {
    this.person.close()
    await this.service.stop()
  }

  private async boot(): Promise<void> {
    const providers = this.options.live
      ? undefined
      : [
          new ScriptedProvider(),
          new ClaudeCodeProvider({
            workspaces: new GitWorkspaces(
              new Git({ noHooksDir: join(this.profileDir, 'git', 'no-hooks') }),
              this.profileDir
            ),
            program: process.execPath,
            prefixArgs: [this.agent]
          })
        ]
    this.service = await startService({
      profileDir: this.profileDir,
      personSecret: this.secret,
      sweepMs: 50,
      credentials: new MemoryCredentialStore(),
      ...(providers ? { providers } : {})
    })
    this.person = await DirectorClient.connect(this.service.endpoint, {
      token: this.service.token,
      client: 'desktop',
      protocol: PROTOCOL_VERSION,
      personSecret: this.secret
    })
  }
}
