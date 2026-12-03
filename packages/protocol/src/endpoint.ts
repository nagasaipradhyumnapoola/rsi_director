import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { posix } from 'node:path'

/** Unix sockets fail to bind past roughly 104 bytes on some systems. */
const MAX_SOCKET_PATH = 100

const digest = (profileDir: string, platform: NodeJS.Platform): string =>
  createHash('sha256')
    .update(platform === 'win32' ? profileDir.toLowerCase() : profileDir)
    .digest('hex')
    .slice(0, 20)

/**
 * Where a profile's service listens: a named pipe on Windows, a socket in the profile folder
 * elsewhere. One profile, one address, so a second service cannot start on the same database.
 */
export function serviceEndpoint(
  profileDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    return `\\\\.\\pipe\\director-${digest(profileDir, platform)}`
  }
  const inProfile = posix.join(profileDir, 'directord.sock')
  return Buffer.byteLength(inProfile) <= MAX_SOCKET_PATH
    ? inProfile
    : posix.join(tmpdir(), `director-${digest(profileDir, platform)}.sock`)
}
