import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const app = fileURLToPath(new URL('..', import.meta.url))
const ui = join(app, 'ui')

/** Ways a page turns text into live markup or code. Agents' words reach this window. */
const FORBIDDEN = [
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'document.write',
  'eval(',
  'new Function',
  'unsafe-inline',
  'unsafe-eval',
  'srcdoc'
]

describe('desktop window safety', () => {
  it('never turns text into markup or code', () => {
    const files = readdirSync(join(ui, 'src'))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => join(ui, 'src', name))
    expect(files.length).toBeGreaterThan(3)
    for (const file of [...files, join(ui, 'index.html')]) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of FORBIDDEN) {
        expect(text.includes(pattern), `${file} uses ${pattern}`).toBe(false)
      }
    }
  })

  it('loads only its own scripts, in the page and in the shell', () => {
    const page = readFileSync(join(ui, 'index.html'), 'utf8')
    expect(page).toMatch(/Content-Security-Policy[^>]*script-src 'self'/)
    const config = JSON.parse(readFileSync(join(app, 'src-tauri', 'tauri.conf.json'), 'utf8')) as {
      app: { security: { csp: string }; windows: Array<{ url?: string }> }
    }
    expect(config.app.security.csp).toContain("script-src 'self'")
    expect(config.app.security.csp).toContain("default-src 'self'")
    expect(config.app.windows.every((window) => !window.url?.startsWith('http'))).toBe(true)
  })
})
