import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const src = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@director/proc': src('./packages/proc/src/index.ts'),
      '@director/git': src('./packages/git/src/index.ts'),
      '@director/core': src('./packages/core/src/index.ts'),
      '@director/profile': src('./packages/profile/src/index.ts'),
      '@director/protocol': src('./packages/protocol/src/index.ts'),
      '@director/providers': src('./packages/providers/src/index.ts'),
      '@director/verify': src('./packages/verify/src/index.ts'),
      '@director/memory': src('./packages/memory/src/index.ts'),
      '@director/rsi': src('./packages/rsi/src/index.ts'),
      '@director/directord': src('./apps/directord/src/index.ts')
    }
  },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'apps/*/ui/src/**/*.test.ts'
    ],
    testTimeout: 20_000
  }
})
