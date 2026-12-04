import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type EvidenceFile = { name: string; content: string }

export type Manifest = {
  createdAt: string
  files: Array<{ name: string; bytes: number; sha256: string }>
}

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * Writes evidence files into a new folder with a manifest of their SHA-256 sums, so a reader can
 * tell a file was changed after export. The folder must not exist yet: an export never mixes
 * with, or overwrites, anything already there. Callers redact content before it gets here.
 */
export async function writeEvidence(
  dir: string,
  files: readonly EvidenceFile[],
  now: Date = new Date()
): Promise<Manifest> {
  await mkdir(dir, { recursive: false, mode: 0o700 })
  const manifest: Manifest = { createdAt: now.toISOString(), files: [] }
  for (const file of files) {
    if (!FILE_NAME.test(file.name) || file.name === 'manifest.json' || file.name === 'SHA256SUMS') {
      throw new Error(`${file.name} cannot name an evidence file.`)
    }
    const bytes = Buffer.from(file.content, 'utf8')
    // oxlint-disable-next-line no-await-in-loop -- small files, written in a fixed order
    await writeFile(join(dir, file.name), bytes, { flag: 'wx', mode: 0o600 })
    manifest.files.push({
      name: file.name,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    })
  }
  await writeFile(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600
  })
  const sums = manifest.files.map((file) => `${file.sha256}  ${file.name}\n`).join('')
  await writeFile(join(dir, 'SHA256SUMS'), sums, { flag: 'wx', mode: 0o600 })
  return manifest
}
