#!/usr/bin/env node
import './quiet-warnings.js'
import { createInterface } from 'node:readline'
import { isAbsolute } from 'node:path'
import { parseArgs } from 'node:util'
import { profileLocation } from '@director/profile'

// Loaded after the warning filter; see the CLI's main for why.
const { ServiceAlreadyRunning, startService } = await import('./service.js')

const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`)

/** The desktop writes one line, the secret, then closes stdin; it never touches a file. */
function readSecret(timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: process.stdin })
    const timer = setTimeout(() => {
      lines.close()
      reject(new Error('No person secret arrived on stdin.'))
    }, timeoutMs)
    lines.once('line', (line) => {
      clearTimeout(timer)
      lines.close()
      resolve(line.trim())
    })
  })
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      profile: { type: 'string' },
      'person-stdin': { type: 'boolean', default: false }
    }
  })
  const profileDir = values.profile ?? profileLocation(process.env).dir
  if (!isAbsolute(profileDir)) {
    log(`--profile must be an absolute path, not ${profileDir}.`)
    return 2
  }
  let personSecret: string | null = null
  if (values['person-stdin']) {
    personSecret = await readSecret()
    if (personSecret.length < 32) {
      log('The person secret is too short; it needs at least 32 characters.')
      return 2
    }
  }
  let service
  try {
    service = await startService({ profileDir, personSecret, log })
  } catch (error) {
    if (error instanceof ServiceAlreadyRunning) {
      log(error.message)
      return 3
    }
    throw error
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void service.stop())
  }
  await service.stopped
  return 0
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log(
      `directord failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
    )
    process.exit(1)
  }
)
