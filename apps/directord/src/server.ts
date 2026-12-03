import { createHash, timingSafeEqual } from 'node:crypto'
import type { Socket } from 'node:net'
import { DirectorError } from '@director/core'
import {
  FrameDecoder,
  PROTOCOL_ERRORS,
  PROTOCOL_VERSION,
  Params,
  ProtocolError,
  encodeFrame,
  isRecord,
  type Channel,
  type Frame,
  type HelloResult,
  type Method
} from '@director/protocol'
import type { Followers } from './followers.js'
import type { Handlers, Session } from './handlers.js'
import { errorText } from './runner.js'

export type ConnectionContext = {
  token: string
  /** The desktop's per-launch secret, or null when no desktop started this service. */
  personSecret: string | null
  version: string
  handlers: Handlers
  followers: Followers
  terminalApprovals: () => boolean
  log: (line: string) => void
}

/** A client that stops reading is cut off rather than allowed to grow the service's memory. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

/** Compares equal-length digests, so the time taken says nothing about the secret. */
function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected))
}

function errorBody(error: unknown, log: (line: string) => void): { code: string; message: string } {
  if (error instanceof DirectorError || error instanceof ProtocolError) {
    return { code: error.code, message: error.message }
  }
  log(
    `unexpected error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
  )
  return {
    code: PROTOCOL_ERRORS.internal,
    message: `Director hit an unexpected error: ${errorText(error)}. The service log has details.`
  }
}

/** Serves one client connection: a hello first, then requests answered one at a time, in order. */
export function serveConnection(socket: Socket, ctx: ConnectionContext): void {
  const owner = {}
  let session: Session | null = null
  let queue = Promise.resolve()
  const decoder = new FrameDecoder()

  const send = (frame: Frame) => {
    if (socket.destroyed) {
      return
    }
    socket.write(encodeFrame(frame))
    if (socket.writableLength > MAX_BUFFERED_BYTES) {
      ctx.log('a client stopped reading; closing its connection')
      socket.destroy()
    }
  }

  const hello = (params: Params): HelloResult => {
    if (!sameSecret(params.str('token', 200), ctx.token)) {
      throw new ProtocolError(PROTOCOL_ERRORS.unauthorized, 'The service token does not match.')
    }
    const protocol = params.int('protocol', 0, 1_000)
    if (protocol !== PROTOCOL_VERSION) {
      throw new ProtocolError(
        PROTOCOL_ERRORS.unauthorized,
        `This client speaks protocol ${protocol}; the service speaks ${PROTOCOL_VERSION}. Restart the service with director service stop.`
      )
    }
    params.oneOf('client', ['cli', 'desktop'] as const)
    let channel: Channel = 'terminal'
    const secret = params.optStr('personSecret', 200)
    if (secret !== undefined) {
      if (ctx.personSecret === null || !sameSecret(secret, ctx.personSecret)) {
        throw new ProtocolError(PROTOCOL_ERRORS.unauthorized, 'The person secret does not match.')
      }
      channel = 'person'
    }
    session = { channel, owner, push: send }
    return { version: ctx.version, channel, terminalApprovals: ctx.terminalApprovals() }
  }

  const handle = async (frame: unknown) => {
    if (!isRecord(frame) || typeof frame.id !== 'number' || typeof frame.method !== 'string') {
      throw new ProtocolError(
        PROTOCOL_ERRORS.badFrame,
        'A request needs a numeric id and a method.'
      )
    }
    const { id, method } = frame
    try {
      const params = new Params(frame.params, method)
      let result: unknown
      if (method === 'hello') {
        result = hello(params)
      } else if (!session) {
        throw new ProtocolError(PROTOCOL_ERRORS.unauthorized, 'Say hello before anything else.')
      } else {
        const handler = ctx.handlers[method as Exclude<Method, 'hello'>]
        if (!handler) {
          throw new ProtocolError(PROTOCOL_ERRORS.unknownMethod, `Unknown method ${method}.`)
        }
        result = await handler(params, session)
      }
      send({ id, ok: true, result })
    } catch (error) {
      send({ id, ok: false, error: errorBody(error, ctx.log) })
      if (!session) {
        socket.end()
      }
    }
  }

  socket.on('data', (chunk: Buffer) => {
    let frames: unknown[]
    try {
      frames = decoder.push(chunk)
    } catch (error) {
      ctx.log(`closing a connection: ${errorText(error)}`)
      socket.destroy()
      return
    }
    for (const frame of frames) {
      queue = queue
        .then(() => handle(frame))
        .catch(() => {
          socket.destroy()
        })
    }
  })
  socket.on('close', () => ctx.followers.removeOwner(owner))
  socket.on('error', () => socket.destroy())
}
