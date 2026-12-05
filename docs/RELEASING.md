# Releasing

Each release ships, per platform, a CLI and service archive and, on Windows x64 first, the
desktop installer, with a `SHA256SUMS` file covering every artifact.

| Platform    | Artifacts                                                              |
| ----------- | ---------------------------------------------------------------------- |
| Windows x64 | `director-<v>-windows-x64.zip`, `director-desktop-<v>-windows-x64.exe` |
| macOS       | `director-<v>-macos-<arch>.tar.gz`                                     |
| Linux       | `director-<v>-linux-<arch>.tar.gz`                                     |

Desktop builds for macOS and Linux come later; the CLI archives already run there.

## Build locally

```
pnpm install
pnpm build
node scripts/release.mjs            # CLI and service archive
node scripts/release.mjs --desktop  # also the desktop installer (Rust and the Tauri CLI)
```

Artifacts land in `release/<version>/`. The archive holds the built JavaScript of every runtime
package under `node_modules/@director/`, launchers in `bin/`, the license and an `INSTALL.txt`.
Director has no third-party runtime dependencies; it needs Node.js 22.13 or later and git.

The desktop installer carries the same files as an `app` resource; the window's shell finds the
bridge there and runs it with the `node` on PATH, or the one `DIRECTOR_NODE` names.

## Publish

Set the same version in every `package.json`, both `version.ts` files, `Cargo.toml` and
`tauri.conf.json`, then push a tag naming it, such as `v0.1.0`; a tag that does not match stops the
build. The tag runs the release workflow on Windows, macOS and Linux, checks each
build with `pnpm check`, combines the checksums, verifies them, and creates a **draft** GitHub
release. A person reads it and publishes it; nothing is published without that step. A manual run
of the workflow keeps the artifacts as workflow artifacts only.

## Verify a download

```
sha256sum -c SHA256SUMS          # Linux
shasum -a 256 -c SHA256SUMS      # macOS
Get-FileHash .\director-0.1.0-windows-x64.zip -Algorithm SHA256   # Windows, compare by eye
```

Installers are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper will warn.
