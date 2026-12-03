import { createHash, randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute, posix } from 'node:path'

/** Unix sockets fail to bind past roughly 104 bytes on some systems. */
const MAX_SOCKET_PATH = 100

/** Folders every user can write to; never a home for the socket. */
const SHARED_TMP = /^\/(private\/)?(var\/)?tmp(\/|$)/

/**
 * Refuses a socket folder another user could write to or that someone else owns, so nobody can
 * put their own socket where clients will look. The service checks before it binds.
 */
export async function assertPrivateFolder(socketPath: string): Promise<void> {
  const folder = posix.dirname(socketPath)
  const info = await stat(folder)
  const uid = process.getuid?.()
  if ((uid !== undefined && info.uid !== uid) || (info.mode & 0o022) !== 0) {
    throw new Error(
      `${folder} is not private to this user, so it cannot hold the service socket. ` +
        'Set DIRECTOR_HOME to a shorter absolute path inside your home folder.'
    )
  }
}

const digest = (profileDir: string, platform: NodeJS.Platform): string =>
  createHash('sha256')
    .update(platform === 'win32' ? profileDir.toLowerCase() : profileDir)
    .digest('hex')
    .slice(0, 20)

/**
 * The address whose binding makes a service the profile's only one. Elsewhere than Windows,
 * clients connect here too: a socket inside the profile folder, which only the user can enter.
 * On Windows clients never use it, so a pipe of that name made by someone else can block a start
 * but never receive a token.
 */
export function serviceEndpoint(
  profileDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  const name = `director-${digest(profileDir, platform)}`
  if (platform === 'win32') {
    return `\\\\.\\pipe\\${name}-lock`
  }
  const inProfile = posix.join(profileDir, 'directord.sock')
  if (Buffer.byteLength(inProfile) <= MAX_SOCKET_PATH) {
    return inProfile
  }
  // Only per-user folders: a shared one such as /tmp would let another user take the name first.
  // macOS gives each user a private TMPDIR under /var/folders; Linux has XDG_RUNTIME_DIR.
  const runtime = platform === 'darwin' ? env.TMPDIR : env.XDG_RUNTIME_DIR
  if (runtime && isAbsolute(runtime) && !SHARED_TMP.test(runtime)) {
    return posix.join(runtime, `${name}.sock`)
  }
  throw new Error(
    `The profile path ${profileDir} is too long for a socket. Set DIRECTOR_HOME to a shorter absolute path.`
  )
}

/**
 * Where clients connect. On Windows it is a pipe with a fresh random name each launch, written
 * only to the user's service file, so nobody can create it first and collect what clients send.
 */
export function clientEndpoint(lock: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? `\\\\.\\pipe\\director-${randomBytes(16).toString('hex')}` : lock
}
