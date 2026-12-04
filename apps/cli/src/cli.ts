import { parseArgs } from 'node:util'
import { RemoteError } from '@director/protocol'
import { openClient, type SpawnService } from './connection.js'
import { UsageError, type Command, type CommandIo, type Values } from './commands/context.js'
import {
  approvals,
  approve,
  budget,
  cancel,
  decline,
  pause,
  resume,
  service
} from './commands/control.js'
import { evaluator, exportEvidence, verify } from './commands/evidence.js'
import { doctor, formatDoctor, machineDeps, type DoctorDeps } from './commands/doctor.js'
import { policy, proposals, reasoner } from './commands/improvement.js'
import { memory } from './commands/memory.js'
import { list, project, start, status } from './commands/missions.js'
import { attach, follow } from './commands/watch.js'
import { EXIT } from './exit.js'
import { readSecretLine } from './secret-input.js'
import { VERSION } from './version.js'

export { EXIT } from './exit.js'

export type Io = {
  out: (text: string) => void
  err: (text: string) => void
  env: NodeJS.ProcessEnv
  cwd?: string
  keys?: NodeJS.ReadStream
  /** Asks for the terminal approval code; defaults to a hidden prompt on stdin. */
  readCode?: () => Promise<string>
  /** Asks for an API key; defaults to a hidden prompt on stdin. */
  readSecret?: (prompt: string) => Promise<string>
  /** Stands in for the machine in tests. */
  doctorDeps?: DoctorDeps
  /** Starts the service when none answers; tests start one in this process instead. */
  spawnService?: SpawnService
}

const HELP = `director ${VERSION}

Usage: director <command> [arguments] [options]

Projects and missions:
  project add <folder> [--name <name>]   Register a repository
  project list                           List projects
  start <project> "<goal>"               Start a mission (--plan <file>, --provider scripted,
                                         claude-code, codex or opencode,
                                         --max-usd, --max-turns, --max-minutes, --workers,
                                         --retries, --follow, --policy <version> to try
                                         a candidate, which needs a person)
  list [--limit <n>]                     List missions, newest first
  status <mission>                       Show a mission's tasks, budget and approvals
  follow <mission>                       Print a mission's events until it settles
  attach <mission>                       Follow, with keys to pause, resume or cancel

Control:
  pause <mission> [--reason <text>]      Start nothing new; running work finishes
  resume <mission>
  cancel <mission> [--reason <text>]     Stop the mission and its runs
  budget <mission> --max-usd <n> ...     Change limits; raising one needs a person
  approvals <mission>                    List a mission's approvals
  approve <approval> / decline <approval>   Needs a person: the desktop app, or --code to
                                         type the code it shows once it allows terminal
                                         approvals (each code works once)

Verification and evidence:
  evaluator <project>                    Show the project's protected evaluator
  evaluator set <project> <file>         Replace it from a JSON file; needs a person (--code)
  verify <mission>                       Ask the service to verify finished work now
  export <mission> [--out <folder>]      Write redacted evidence with SHA-256 sums

Project memory:
  memory <project> [--all]               List entries (--all includes forgotten ones)
  memory add <project> <kind> "<text>"   Remember a fact, convention, pitfall or outcome
  memory accept <entry>                  Accept an entry a mission proposed
  memory pin|unpin|forget <entry>        Changing memory needs a person (--code)
  memory compact "<text>" <entry>...     Fold several entries into one

Self-improvement (changes need a person, --code from the terminal):
  reasoner                               Show the reasoner, its limits and which keys are stored
  reasoner set <file>                    Replace its settings from a JSON file
  reasoner key <route>                   Store an API key, typed at a hidden prompt, in the
                                         operating system's credential store
  reasoner forget-key <route>            Remove a stored key
  reasoner review <mission> / runs       Ask about a settled mission now / list past runs
  proposals [--all]                      List what the reasoner proposed
  proposals accept|dismiss <proposal>    Accepting makes a candidate policy; nothing runs it yet
  policy [show <id> | stats]             Policy versions and how missions went under each
  policy replay <mission> <id>           Dry run: what a past mission's tasks would start with
  policy candidate <file> "<note>"       Make a candidate from a JSON patch
  policy promote <id> / rollback [<id>]  Make a version active; rollback goes to the parent

Service and machine:
  service status | stop                  The background service for this profile
  doctor                                 Check Node, git, the profile folder and agent CLIs
  version / help

Options:
  --json     Print machine-readable JSON
  -h, --help Show help

A mission ID can be shortened to any unique prefix of 4 or more characters.`

const COMMANDS: Record<string, Command> = {
  project,
  start,
  list,
  status,
  follow,
  attach,
  pause,
  resume,
  cancel,
  budget,
  approvals,
  approve,
  decline,
  service,
  evaluator,
  verify,
  export: exportEvidence,
  memory,
  reasoner,
  proposals,
  policy
}

const OPTIONS = {
  json: { type: 'boolean', default: false },
  all: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', default: false },
  follow: { type: 'boolean', default: false },
  name: { type: 'string' },
  plan: { type: 'string' },
  out: { type: 'string' },
  policy: { type: 'string' },
  provider: { type: 'string' },
  reason: { type: 'string' },
  code: { type: 'boolean' },
  limit: { type: 'string' },
  'max-usd': { type: 'string' },
  'max-turns': { type: 'string' },
  'max-minutes': { type: 'string' },
  workers: { type: 'string' },
  retries: { type: 'string' }
} as const

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs one invocation and returns its exit code. Never calls process.exit. */
export async function runCli(argv: readonly string[], io: Io): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: OPTIONS })
  } catch (error) {
    io.err(`${message(error)}\nRun director help.`)
    return EXIT.usage
  }
  const { values, positionals } = parsed
  const [command = 'help', ...rest] = positionals

  if (values.version || command === 'version') {
    io.out(values.json ? JSON.stringify({ version: VERSION }) : VERSION)
    return EXIT.ok
  }
  if (values.help || command === 'help') {
    io.out(HELP)
    return EXIT.ok
  }
  if (command === 'doctor') {
    if (rest.length > 0) {
      io.err(`director doctor takes no arguments; got ${rest.join(' ')}.`)
      return EXIT.usage
    }
    const report = await doctor(io.doctorDeps ?? machineDeps(io.env))
    io.out(
      values.json ? JSON.stringify(report, null, 2) : `director ${VERSION}\n${formatDoctor(report)}`
    )
    return report.ok ? EXIT.ok : EXIT.problem
  }
  const run = COMMANDS[command]
  if (!run) {
    io.err(`Unknown command: ${command}. Run director help.`)
    return EXIT.usage
  }

  const commandIo: CommandIo = {
    out: io.out,
    err: io.err,
    cwd: io.cwd ?? process.cwd(),
    json: values.json,
    readCode: io.readCode ?? (() => readSecretLine('Code shown in the desktop: ')),
    readSecret: io.readSecret ?? ((prompt) => readSecretLine(prompt)),
    ...(io.keys ? { keys: io.keys } : {})
  }
  // Stopping or asking after the service should not start one.
  const startService = !(command === 'service' && rest[0] !== undefined)
  let client
  try {
    client = await openClient(io.env, io.spawnService, startService)
  } catch (error) {
    io.err(message(error))
    return EXIT.problem
  }
  if (!client) {
    io.err('No Director service is running for this profile.')
    return EXIT.problem
  }
  try {
    return await run(client, rest, values as Values, commandIo)
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\nRun director help.`)
      return EXIT.usage
    }
    if (error instanceof RemoteError) {
      io.err(error.message)
      return EXIT.problem
    }
    throw error
  } finally {
    client.close()
  }
}
