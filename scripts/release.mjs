// Builds release artifacts for this machine's platform into release/<version>/, with SHA-256 sums.
//   node scripts/release.mjs            the CLI and service archive
//   node scripts/release.mjs --desktop  also the desktop app (needs Rust and the Tauri CLI)
// Run `pnpm build` first. Publishing the artifacts anywhere is a separate, deliberate step.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const desktop = process.argv.includes('--desktop')
const version = JSON.parse(readFileSync(join(root, 'apps/cli/package.json'), 'utf8')).version
const platform = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform]
const target = `${platform}-${process.arch}`
const out = join(root, 'release', version)
const name = `director-${version}-${target}`
const stage = join(out, 'stage', name)

/** Everything the CLI, service and desktop bridge load at run time; the studies stay behind. */
const RUNTIME = [
  'packages/proc',
  'packages/profile',
  'packages/core',
  'packages/git',
  'packages/protocol',
  'packages/providers',
  'packages/verify',
  'packages/memory',
  'packages/rsi',
  'apps/directord',
  'apps/cli',
  'apps/desktop'
]

function run(program, args, cwd = root) {
  execFileSync(program, args, { cwd, stdio: 'inherit', shell: false })
}

/** Copies a package's built JavaScript, never its sources, tests, maps or build caches. */
function copyPackage(dir) {
  const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
  const dist = join(root, dir, 'dist')
  if (!existsSync(dist)) {
    throw new Error(`${dir} is not built. Run pnpm build first.`)
  }
  const into = join(stage, 'node_modules', manifest.name)
  mkdirSync(into, { recursive: true })
  const { devDependencies: _dev, scripts: _scripts, ...shipped } = manifest
  writeFileSync(join(into, 'package.json'), `${JSON.stringify(shipped, null, 2)}\n`)
  cpSync(dist, join(into, 'dist'), {
    recursive: true,
    filter: (path) =>
      statSync(path).isDirectory() ||
      (path.endsWith('.js') && !path.endsWith('.test.js') && !path.endsWith('test-support.js'))
  })
}

function launchers() {
  const bin = join(stage, 'bin')
  mkdirSync(bin)
  for (const [command, pkg] of [
    ['director', 'cli'],
    ['directord', 'directord']
  ]) {
    const script = `node_modules/@director/${pkg}/dist/main.js`
    writeFileSync(
      join(bin, `${command}.cmd`),
      `@echo off\r\nnode "%~dp0..\\${script.replaceAll('/', '\\')}" %*\r\n`
    )
    const sh = join(bin, command)
    writeFileSync(sh, `#!/bin/sh\nexec node "$(dirname "$0")/../${script}" "$@"\n`)
    chmodSync(sh, 0o755)
  }
}

function archive() {
  if (process.platform === 'win32') {
    // Windows' own bsdtar writes zip files; a GNU tar earlier on PATH cannot.
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    run(tar, ['-a', '-c', '-f', `${name}.zip`, '-C', 'stage', name], out)
    return `${name}.zip`
  }
  run('tar', ['-czf', `${name}.tar.gz`, '-C', 'stage', name], out)
  return `${name}.tar.gz`
}

/** The desktop app, with the staged runtime as its `app` resource beside the bridge. */
function desktopBundle() {
  const tauri = join(root, 'apps/desktop/src-tauri')
  const resources = join(tauri, 'resources', 'app')
  rmSync(resources, { recursive: true, force: true })
  cpSync(stage, resources, { recursive: true })
  const bundles = { windows: 'nsis', macos: 'dmg', linux: 'appimage' }[platform]
  const config = JSON.stringify({
    bundle: { active: true, targets: [bundles], resources: { 'resources/app/': 'app/' } }
  })
  run('cargo', ['tauri', 'build', '--bundles', bundles, '--config', config], tauri)
  const made = join(tauri, 'target', 'release', 'bundle', bundles)
  const files = []
  for (const file of readdirSync(made)) {
    if (/\.(exe|dmg|AppImage)$/.test(file)) {
      const renamed = `director-desktop-${version}-${target}${file.slice(file.lastIndexOf('.'))}`
      cpSync(join(made, file), join(out, renamed))
      files.push(renamed)
    }
  }
  return files
}

function sums(files) {
  const lines = files.map((file) => {
    const hash = createHash('sha256')
      .update(readFileSync(join(out, file)))
      .digest('hex')
    return `${hash}  ${file}\n`
  })
  writeFileSync(join(out, 'SHA256SUMS'), lines.join(''))
  return lines
}

rmSync(out, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
for (const dir of RUNTIME) {
  copyPackage(dir)
}
launchers()
cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'))
cpSync(join(root, 'README.md'), join(stage, 'README.md'))
writeFileSync(
  join(stage, 'INSTALL.txt'),
  [
    `Director ${version} for ${target}`,
    '',
    'Needs Node.js 22.13 or later and git on PATH.',
    'Put the bin folder on PATH, then run: director doctor',
    ''
  ].join('\n')
)
const files = [archive(), ...(desktop ? desktopBundle() : [])]
process.stdout.write(sums(files).join(''))
process.stdout.write(`release artifacts in ${relative(root, out)}\n`)
