import type { MissionEvent } from '@director/core'
import { connect, type Socket } from 'node:net'
import {
  FrameDecoder,
  ProtocolError,
  encodeFrame,
  isRecord,
  type ErrorBody,
  type PushFrame
} from './frames.js'
import type { Hello, HelloResult, Method, Methods } from './methods.js'

/** An error the service answered with. `code` is the service's, such as not_found. */
export class RemoteError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'RemoteError'
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Follower = { onEvent: (event: MissionEvent) => void; onEnd: (reason: string) => void }

export type Following = { sub: number; missionId: string; stop: () => Promise<void> }

/** One connection to a profile's service. Requests are answered in any order, matched by ID. */
export class DirectorClient {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly followers = new Map<number, Follower>()
  private closedError: Error | null = null
  /** Pushes for a subscription whose reply has not been read yet. */
  private unclaimed: PushFrame[] = []
  hello: HelloResult | null = null

  private constructor(private readonly socket: Socket) {
    const decoder = new FrameDecoder()
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) {
          this.receive(frame)
        }
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)))
      }
    })
    socket.on('close', () =>
      this.fail(new RemoteError('closed', 'The Director service closed the connection.'))
    )
    socket.on('error', (error) => this.fail(error))
  }

  static async connect(endpoint: string, hello: Hello, timeoutMs = 5_000): Promise<DirectorClient> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const attempt = connect(endpoint)
      const timer = setTimeout(() => {
        attempt.destroy()
        reject(new Error(`No answer from the Director service at ${endpoint}.`))
      }, timeoutMs)
      attempt.once('connect', () => {
        clearTimeout(timer)
        attempt.removeAllListeners('error')
        resolve(attempt)
      })
      attempt.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    const client = new DirectorClient(socket)
    try {
      client.hello = await client.call('hello', hello)
    } catch (error) {
      client.close()
      throw error
    }
    return client
  }

  call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    if (this.closedError) {
      return Promise.reject(this.closedError)
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.socket.write(encodeFrame({ id, method, params }))
    })
  }

  /** Streams a mission's events from `after` on, then live, until the mission settles. */
  async follow(
    mission: string,
    after: number,
    onEvent: (event: MissionEvent) => void,
    onEnd: (reason: string) => void
  ): Promise<Following> {
    const { sub, missionId } = await this.call('mission.follow', { mission, after })
    this.followers.set(sub, { onEvent, onEnd })
    const early = this.unclaimed.filter((item) => item.sub === sub)
    this.unclaimed = this.unclaimed.filter((item) => item.sub !== sub)
    for (const frame of early) {
      this.deliver(frame)
    }
    return {
      sub,
      missionId,
      stop: async () => {
        if (this.followers.delete(sub) && !this.closedError) {
          await this.call('mission.unfollow', { sub })
        }
      }
    }
  }

  close(): void {
    this.socket.end()
    this.socket.destroy()
  }

  private receive(frame: unknown): void {
    if (!isRecord(frame)) {
      throw new ProtocolError('bad_frame', 'The service sent a frame that is not an object.')
    }
    if (typeof frame.push === 'string') {
      const push = frame as PushFrame
      if (this.followers.has(push.sub)) {
        this.deliver(push)
      } else if (this.unclaimed.push(push) > 10_000) {
        this.unclaimed.shift()
      }
      return
    }
    const id = Number(frame.id)
    const waiting = this.pending.get(id)
    if (!waiting) {
      return
    }
    this.pending.delete(id)
    if (frame.ok === true) {
      waiting.resolve(frame.result)
    } else {
      const body = (isRecord(frame.error) ? frame.error : {}) as Partial<ErrorBody>
      waiting.reject(
        new RemoteError(body.code ?? 'internal', body.message ?? 'The request failed.')
      )
    }
  }

  private deliver(push: PushFrame): void {
    const follower = this.followers.get(push.sub)
    if (!follower) {
      return
    }
    if (push.push === 'event') {
      follower.onEvent(push.event)
    } else {
      this.followers.delete(push.sub)
      follower.onEnd(push.reason)
    }
  }

  private fail(error: Error): void {
    if (this.closedError) {
      return
    }
    this.closedError = error
    for (const waiting of this.pending.values()) {
      waiting.reject(error)
    }
    this.pending.clear()
    for (const follower of this.followers.values()) {
      follower.onEnd('the connection closed')
    }
    this.followers.clear()
  }
}
