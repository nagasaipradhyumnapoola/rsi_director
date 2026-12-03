import { stat } from 'node:fs/promises'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { envValue, windowsSystemBinary } from './system-binary.js'

/** What `spawn` is handed: a file that exists, and arguments ready for it. */
export type Launch = {
  file: string
  args: string[]
  /** Set when the arguments are already one quoted cmd.exe command line. */
  verbatim: boolean
}

export class CommandNotFoundError extends Error {
  constructor(readonly program: string) {
    super(`${program} was not found on PATH.`)
    this.name = 'CommandNotFoundError'
  }
}

export class UnsafeArgumentError extends Error {
  constructor(readonly argument: string) {
    super(
      `Cannot pass ${JSON.stringify(argument)} to a .cmd or .bat program: cmd.exe would read ` +
        'its quotes, % or ! as syntax. Install a native build of the program instead.'
    )
    this.name = 'UnsafeArgumentError'
  }
}

/**
 * Finds the file a bare program name runs. Only absolute PATH entries are searched, and never the
 * current folder, so a file a worker leaves in a repository cannot stand in for a real tool.
 * Relative paths are refused for the same reason.
 */
export async function resolveCommand(
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<Launch> {
  const file = isAbsolute(program) ? program : await searchPath(program, env, platform)
  if (platform === 'win32' && /^\.(cmd|bat)$/i.test(extname(file))) {
    return viaCmd(file, args, env)
  }
  return { file, args: [...args], verbatim: false }
}

async function searchPath(
  program: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<string> {
  if (/[\\/]/.test(program)) {
    throw new Error(`${program} is a relative path; pass a bare program name or an absolute path.`)
  }
  const dirs = (envValue(env, 'PATH') ?? '')
    .split(platform === 'win32' ? ';' : delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir && isAbsolute(dir))
  const extensions =
    platform === 'win32' && !extname(program)
      ? (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : ['']
  // Checked together, but the first match in PATH order wins, as a shell would pick it.
  const candidates = dirs.flatMap((dir) =>
    extensions.map((extension) => join(dir, program + extension))
  )
  const found = await Promise.all(candidates.map(isFile))
  const index = found.indexOf(true)
  if (index === -1) {
    throw new CommandNotFoundError(program)
  }
  return candidates[index] as string
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** cmd.exe expands % and ! even inside quotes, and a stray quote ends the quoting. */
const CMD_UNSAFE = /["%!\r\n\0]/

function viaCmd(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Launch {
  for (const part of [file, ...args]) {
    if (CMD_UNSAFE.test(part)) {
      throw new UnsafeArgumentError(part)
    }
  }
  const line = [file, ...args].map((part) => `"${part}"`).join(' ')
  // /d skips AutoRun commands; /s takes everything between the outer quotes literally.
  return {
    file: windowsSystemBinary('cmd.exe', env),
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true
  }
}
