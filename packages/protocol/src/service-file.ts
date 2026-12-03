import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isRecord } from './frames.js'

/** What a running service tells its clients. Readable only by the user who owns the profile. */
export type ServiceFile = {
  pid: number
  endpoint: string
  token: string
  version: string
  startedAt: string
}

export const serviceFilePath = (profileDir: string): string => join(profileDir, 'directord.json')

export const newToken = (): string => randomBytes(32).toString('base64url')

export async function writeServiceFile(profileDir: string, file: ServiceFile): Promise<void> {
  const path = serviceFilePath(profileDir)
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(file, null, 2), { mode: 0o600 })
  await rename(temp, path)
}

export async function readServiceFile(profileDir: string): Promise<ServiceFile | null> {
  let text: string
  try {
    text = await readFile(serviceFilePath(profileDir), 'utf8')
  } catch {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    if (
      isRecord(value) &&
      typeof value.pid === 'number' &&
      typeof value.endpoint === 'string' &&
      typeof value.token === 'string' &&
      typeof value.version === 'string' &&
      typeof value.startedAt === 'string'
    ) {
      return value as ServiceFile
    }
  } catch {
    // A file cut short by a crash reads as no service.
  }
  return null
}

/** Removes the file only if it still names this service, so a successor's file survives. */
export async function removeServiceFile(profileDir: string, token: string): Promise<void> {
  const current = await readServiceFile(profileDir)
  if (current?.token === token) {
    await rm(serviceFilePath(profileDir), { force: true })
  }
}
