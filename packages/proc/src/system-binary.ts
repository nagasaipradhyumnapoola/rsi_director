import { isAbsolute, join } from 'node:path'

/**
 * A Windows system program by absolute path, so a same-named file earlier on PATH or in the
 * current folder is never what runs.
 */
export function windowsSystemBinary(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = envValue(env, 'SystemRoot')
  const windows = root && isAbsolute(root) ? root : 'C:\\Windows'
  return join(windows, 'System32', name)
}

/** Reads an environment variable the way Windows does: names are case-insensitive. */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) {
    return env[name]
  }
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) {
      return value
    }
  }
  return undefined
}
