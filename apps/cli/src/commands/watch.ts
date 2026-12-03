import { emitKeypressEvents } from 'node:readline'
import type { MissionEvent } from '@director/core'
import type { DirectorClient } from '@director/protocol'
import { EXIT } from '../exit.js'
import { formatEvent } from '../format.js'
import { need, type Command, type CommandIo } from './context.js'

/** Prints a mission's events as they happen until it settles. Exit 0 only when verified. */
export async function followMission(
  client: DirectorClient,
  mission: string,
  io: CommandIo,
  onStart?: (stop: () => void) => void
): Promise<number> {
  const reason = await new Promise<string>((resolve, reject) => {
    client
      .follow(
        mission,
        0,
        (event: MissionEvent) => io.out(io.json ? JSON.stringify(event) : formatEvent(event)),
        resolve
      )
      .then(
        (following) =>
          onStart?.(() => {
            void following.stop().finally(() => resolve('detached'))
          }),
        reject
      )
  })
  if (!io.json) {
    io.out(`-- ${reason}`)
  }
  return reason === 'the mission is verified' || reason === 'detached' ? EXIT.ok : EXIT.problem
}

export const follow: Command = (client, args, _values, io) =>
  followMission(client, need(args, 0, 'a mission ID'), io)

const KEYS_HELP = 'Keys: p pause, r resume, c cancel, q detach (the mission keeps running).'

/** Follows a mission and lets the keyboard pause, resume or cancel it. */
export const attach: Command = async (client, args, _values, io) => {
  const mission = need(args, 0, 'a mission ID')
  const keys = io.keys
  if (!keys?.isTTY) {
    return followMission(client, mission, io)
  }
  io.out(KEYS_HELP)
  emitKeypressEvents(keys)
  keys.setRawMode(true)
  keys.resume()
  const act = (method: 'mission.pause' | 'mission.resume' | 'mission.cancel') =>
    client.call(method, { mission }).catch((error: unknown) => {
      io.err(error instanceof Error ? error.message : String(error))
    })
  let onKey: ((text: string, key: { name?: string; ctrl?: boolean }) => void) | null = null
  try {
    return await followMission(client, mission, io, (stop) => {
      onKey = (_text, key) => {
        if (key.name === 'q' || (key.ctrl && key.name === 'c')) {
          stop()
        } else if (key.name === 'p') {
          void act('mission.pause')
        } else if (key.name === 'r') {
          void act('mission.resume')
        } else if (key.name === 'c') {
          void act('mission.cancel')
        }
      }
      keys.on('keypress', onKey)
    })
  } finally {
    if (onKey) {
      keys.off('keypress', onKey)
    }
    keys.setRawMode(false)
    keys.pause()
  }
}
