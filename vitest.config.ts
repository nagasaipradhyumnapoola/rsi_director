import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const src = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@director/proc': src('./packages/proc/src/index.ts'),
      '@director/core': src('./packages/core/src/index.ts'),
      '@director/profile': src('./packages/profile/src/index.ts')
    }
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    testTimeout: 20_000
  }
})
