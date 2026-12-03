import type { MissionEvent } from '@director/core'

/** One frame is one line of JSON; a longer line ends the connection. */
export const MAX_FRAME_BYTES = 1024 * 1024

export type RequestFrame = { id: number; method: string; params?: unknown }
export type ErrorBody = { code: string; message: string }
export type ResponseFrame =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: ErrorBody }
/** Sent unasked to a client that follows a mission. */
export type PushFrame =
  { push: 'event'; sub: number; event: MissionEvent } | { push: 'end'; sub: number; reason: string }
export type Frame = RequestFrame | ResponseFrame | PushFrame

/** Codes the protocol adds to the engine's own error codes. */
export const PROTOCOL_ERRORS = {
  badFrame: 'bad_frame',
  unauthorized: 'unauthorized',
  unknownMethod: 'unknown_method',
  internal: 'internal'
} as const

export class ProtocolError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ProtocolError'
  }
}

export function encodeFrame(frame: Frame): string {
  return `${JSON.stringify(frame)}\n`
}

/** Splits a byte stream into JSON frames. Throws on a frame that is too long or not JSON. */
export class FrameDecoder {
  private pending: Buffer = Buffer.alloc(0)

  constructor(private readonly max = MAX_FRAME_BYTES) {}

  push(chunk: Buffer | string): unknown[] {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    this.pending = this.pending.length === 0 ? bytes : Buffer.concat([this.pending, bytes])
    const frames: unknown[] = []
    let newline = this.pending.indexOf(0x0a)
    while (newline !== -1) {
      const line = this.pending.subarray(0, newline).toString('utf8').trim()
      this.pending = this.pending.subarray(newline + 1)
      if (line) {
        frames.push(parseLine(line))
      }
      newline = this.pending.indexOf(0x0a)
    }
    if (this.pending.length > this.max) {
      throw new ProtocolError(PROTOCOL_ERRORS.badFrame, 'A frame is longer than 1 MiB.')
    }
    return frames
  }
}

function parseLine(line: string): unknown {
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
    throw new ProtocolError(PROTOCOL_ERRORS.badFrame, 'A frame is longer than 1 MiB.')
  }
  try {
    return JSON.parse(line) as unknown
  } catch {
    throw new ProtocolError(PROTOCOL_ERRORS.badFrame, 'A frame is not valid JSON.')
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
