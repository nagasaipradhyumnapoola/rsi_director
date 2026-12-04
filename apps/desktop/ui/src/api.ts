/** The window's only way out: the shell's `bridge` command, which forwards to the bridge process. */
type Tauri = {
  core: { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> }
  event: {
    listen: (name: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>
  }
}

const tauri = (): Tauri => {
  // The shell's global, there because the configuration sets withGlobalTauri.
  const found = (globalThis as unknown as Record<string, Tauri | undefined>)['__TAURI__']
  if (!found) {
    throw new Error('This page runs inside the Director desktop app.')
  }
  return found
}

type Reply = { ok: true; result: unknown } | { ok: false; error: string }

async function send(message: Record<string, unknown>): Promise<unknown> {
  const reply = (await tauri().core.invoke('bridge', { message })) as Reply
  if (!reply.ok) {
    throw new Error(reply.error)
  }
  return reply.result
}

export const call = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
  send({ method, params }) as Promise<T>

export const follow = (mission: string, after = 0) =>
  send({ follow: mission, after }) as Promise<{ sub: number; missionId: string }>

export const unfollow = (sub: number) => send({ unfollow: sub })

export const session = (action: 'status' | 'restart') =>
  send({ session: action }) as Promise<{ person: boolean; profile: string }>

export type Push =
  | { push: 'event'; sub: number; event: MissionEventView }
  | { push: 'ended'; sub: number; reason: string }
  | { push: 'session'; person: boolean; profile: string }

export const onPush = (handler: (push: Push) => void) =>
  tauri().event.listen('director', (event) => handler(event.payload as Push))

export type MissionEventView = {
  missionId: string
  seq: number
  type: string
  source: string
  payload: Record<string, unknown>
  at: string
}
