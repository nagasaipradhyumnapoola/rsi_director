#!/usr/bin/env node
import './quiet-warnings.js'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// Loaded after the warning filter; see the CLI's main for why.
const { profileLocation } = await import('@director/profile')
const { Bridge } = await import('./bridge.js')
const { connectAsPerson, launcher, newPersonSecret } = await import('./service.js')
type Outbound = import('./bridge.js').Outbound

const send = (message: Outbound | Record<string, unknown>) =>
  process.stdout.write(`${JSON.stringify(message)}\n`)

/**
 * The desktop shell runs this and talks to it over stdin and stdout, one JSON object per line.
 * Besides the bridge's own messages it answers `{ id, session: 'status' | 'restart' }`.
 */
async function main(): Promise<void> {
  const { dir } = profileLocation(process.env)
  const secret = newPersonSecret()
  const launch = launcher(fileURLToPath(import.meta.resolve('@director/directord/main')))
  let connection = await connectAsPerson(dir, secret, launch)
  let bridge = new Bridge(connection.client, send)
  send({ push: 'session', person: connection.person, profile: dir })

  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    let session: { id?: unknown; session?: unknown } = {}
    try {
      session = JSON.parse(line) as typeof session
    } catch {
      continue
    }
    if (typeof session.id !== 'number' || typeof session.session !== 'string') {
      void bridge.handle(line)
      continue
    }
    const { id } = session
    try {
      if (session.session === 'restart') {
        await bridge.close()
        connection = await connectAsPerson(dir, secret, launch, true)
        bridge = new Bridge(connection.client, send)
      }
      send({ id, ok: true, result: { person: connection.person, profile: dir } })
    } catch (error) {
      send({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  await bridge.close()
}

main().catch((error: unknown) => {
  process.stderr.write(`desktop bridge failed: ${error instanceof Error ? error.message : error}\n`)
  process.exit(1)
})
