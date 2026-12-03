#!/usr/bin/env node
import './quiet-warnings.js'

// Loaded after the warning filter: Node reports its SQLite notice while it loads modules, before
// any module code runs, so a static import would print it before the filter is in place.
const { runCli } = await import('./cli.js')

process.exitCode = await runCli(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  env: process.env,
  // Through `pnpm director`, scripts run at the workspace root; INIT_CWD is where the user was.
  cwd: process.env.INIT_CWD ?? process.cwd(),
  keys: process.stdin
})
