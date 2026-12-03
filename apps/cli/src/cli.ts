import { parseArgs } from 'node:util'
import { doctor, formatDoctor, machineDeps, type DoctorDeps } from './commands/doctor.js'
import { VERSION } from './version.js'

export type Io = {
  out: (text: string) => void
  err: (text: string) => void
  env: NodeJS.ProcessEnv
  /** Stands in for the machine in tests. */
  doctorDeps?: DoctorDeps
}

export const EXIT = { ok: 0, problem: 1, usage: 2 } as const

const HELP = `director ${VERSION}

Usage: director <command> [options]

Commands:
  doctor     Check this machine: Node, git, the profile folder and agent CLIs
  version    Print the version
  help       Show this help

Options:
  --json     Print machine-readable JSON
  -h, --help Show help`

/** Runs one invocation and returns its exit code. Never calls process.exit. */
export async function runCli(argv: readonly string[], io: Io): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', default: false }
      }
    })
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\nRun director help.`)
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
  if (rest.length > 0) {
    io.err(`director ${command} takes no arguments; got ${rest.join(' ')}.`)
    return EXIT.usage
  }
  switch (command) {
    case 'doctor': {
      const report = await doctor(io.doctorDeps ?? machineDeps(io.env))
      io.out(
        values.json
          ? JSON.stringify(report, null, 2)
          : `director ${VERSION}\n${formatDoctor(report)}`
      )
      return report.ok ? EXIT.ok : EXIT.problem
    }
    default:
      io.err(`Unknown command: ${command}. Run director help.`)
      return EXIT.usage
  }
}
