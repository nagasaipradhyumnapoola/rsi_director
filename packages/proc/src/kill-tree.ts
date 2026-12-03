import { spawn } from 'node:child_process'
import { windowsSystemBinary } from './system-binary.js'

const POSIX_GRACE_MS = 1_500

/**
 * Ends a process and everything it started. On Windows taskkill walks the tree; elsewhere the
 * child leads its own process group (it was spawned detached), so the group is signalled.
 * Resolves once the kill was issued; never throws.
 */
export async function killTree(pid: number, platform: NodeJS.Platform = process.platform) {
  if (platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn(windowsSystemBinary('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
      killer.once('error', () => resolve())
      killer.once('close', () => resolve())
    })
    return
  }
  signalGroup(pid, 'SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, POSIX_GRACE_MS))
  signalGroup(pid, 'SIGKILL')
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    // Already gone.
  }
}
