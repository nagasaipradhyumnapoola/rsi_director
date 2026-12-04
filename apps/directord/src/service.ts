import { chmod, rm } from 'node:fs/promises'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { DirectorDb, DirectorEngine, systemClock, type Clock } from '@director/core'
import { ensureProfile } from '@director/profile'
import {
  assertPrivateFolder,
  clientEndpoint,
  newToken,
  removeServiceFile,
  serviceEndpoint,
  writeServiceFile
} from '@director/protocol'
import { Git } from '@director/git'
import type { CredentialStore, RouteDeps } from '@director/rsi'
import {
  ClaudeCodeProvider,
  CodexProvider,
  OpenCodeProvider,
  ScriptedProvider,
  type Provider,
  type Workspaces
} from '@director/providers'
import { Followers } from './followers.js'
import { createHandlers } from './handlers.js'
import { packsFor, proposeFromMission } from './memory-handlers.js'
import { Reasoner } from './reasoner.js'
import { MissionRunner } from './runner.js'
import { serveConnection } from './server.js'
import { terminalApprovalsOff } from './terminal-approvals.js'
import { verifierFactory } from './verifier.js'
import { GitWorkspaces } from './workspaces.js'
import { VERSION } from './version.js'

export type ServiceOptions = {
  profileDir: string
  /** Given only by the desktop, over this process's stdin. */
  personSecret?: string | null
  providers?: Provider[]
  sweepMs?: number
  /** Where the reasoner's keys live. Default: the operating system's credential store. */
  credentials?: CredentialStore
  /** Tests replace how the reasoner reaches its route. */
  reasonerDeps?: Partial<RouteDeps>
  clock?: Clock
  log?: (line: string) => void
}

export type RunningService = {
  endpoint: string
  token: string
  runner: MissionRunner
  engine: DirectorEngine
  stop: () => Promise<void>
  /** Resolves once the service has stopped, however it was asked to. */
  stopped: Promise<void>
}

/** Every agent this Director can drive. Each finds its CLI on PATH only when a run starts. */
function defaultProviders(workspaces: Workspaces): Provider[] {
  return [
    new ScriptedProvider(),
    new ClaudeCodeProvider({ workspaces }),
    new CodexProvider({ workspaces }),
    new OpenCodeProvider({ workspaces })
  ]
}

export class ServiceAlreadyRunning extends Error {
  constructor(endpoint: string) {
    super(`A Director service is already running for this profile at ${endpoint}.`)
    this.name = 'ServiceAlreadyRunning'
  }
}

function listen(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(endpoint, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function reachable(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(endpoint)
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(1_000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Binding the address is the lock: only one service per profile gets it. */
async function bind(server: Server, endpoint: string): Promise<void> {
  try {
    await listen(server, endpoint)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
      throw error
    }
    if (process.platform === 'win32' || (await reachable(endpoint))) {
      throw new ServiceAlreadyRunning(endpoint)
    }
    // A socket file left by a service that died; nothing answers on it.
    await rm(endpoint, { force: true })
    await listen(server, endpoint)
  }
  if (process.platform !== 'win32') {
    await chmod(endpoint, 0o600)
  }
}

export async function startService(options: ServiceOptions): Promise<RunningService> {
  const log = options.log ?? (() => {})
  await ensureProfile(options.profileDir)
  const lock = serviceEndpoint(options.profileDir)
  if (process.platform !== 'win32') {
    // The socket and the token file live here; a folder made earlier may be looser than that.
    await chmod(options.profileDir, 0o700)
    await assertPrivateFolder(lock)
  }
  const endpoint = clientEndpoint(lock)
  const sockets = new Set<Socket>()
  const server = createServer()
  // Where clients use a different address, the lock only holds the name; it serves nobody.
  const lockServer = endpoint === lock ? null : createServer((socket) => socket.destroy())
  await bind(lockServer ?? server, lock)
  if (lockServer) {
    await listen(server, endpoint)
  }

  const db = new DirectorDb(join(options.profileDir, 'director.db'), options.clock ?? systemClock)
  const engine = new DirectorEngine(db)
  const git = new Git({ noHooksDir: join(options.profileDir, 'git', 'no-hooks') })
  const providers = new Map(
    (options.providers ?? defaultProviders(new GitWorkspaces(git, options.profileDir))).map(
      (provider) => [provider.name, provider]
    )
  )
  const followers = new Followers(engine)
  const reasoner = new Reasoner({
    engine,
    credentials: options.credentials,
    routeDeps: options.reasonerDeps,
    log
  })
  const runner = new MissionRunner({
    engine,
    providers,
    verifierFor: verifierFactory({ engine, git, profileDir: options.profileDir }),
    packsFor: (missionId) => packsFor(engine, missionId),
    settled: (missionId) => {
      if (proposeFromMission(engine, missionId).length > 0) {
        log(`mission ${missionId} suggested project memory for a person to review`)
      }
      reasoner.settled(missionId)
    },
    changed: (missionId) => followers.changed(missionId),
    log,
    sweepMs: options.sweepMs
  })
  const token = newToken()
  const startedAt = new Date().toISOString()
  const state = terminalApprovalsOff()

  let resolveStopped: (() => void) | undefined
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve
  })
  let stopping: Promise<void> | null = null
  const stop = () => {
    stopping ??= (async () => {
      log('stopping')
      await runner.close()
      await reasoner.close()
      followers.endAll('the service stopped')
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      for (const socket of sockets) {
        socket.end()
        socket.destroy()
      }
      await closed
      await new Promise<void>((resolve) =>
        lockServer ? lockServer.close(() => resolve()) : resolve()
      )
      await Promise.all([...providers.values()].map((provider) => provider.close()))
      db.close()
      await removeServiceFile(options.profileDir, token)
      resolveStopped?.()
    })()
    return stopping
  }

  const handlers = createHandlers({
    engine,
    runner,
    followers,
    providers,
    git,
    state,
    reasoner,
    info: { version: VERSION, pid: process.pid, profile: options.profileDir, startedAt },
    stop: () => void stop()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    serveConnection(socket, {
      token,
      personSecret: options.personSecret ?? null,
      version: VERSION,
      handlers,
      followers,
      terminalApprovals: () => state.on,
      log
    })
  })

  await writeServiceFile(options.profileDir, {
    pid: process.pid,
    endpoint,
    token,
    version: VERSION,
    startedAt
  })
  await runner.start()
  log(`listening on ${endpoint}`)
  return { endpoint, token, runner, engine, stop, stopped }
}
