import type { Git } from './git.js'

/**
 * Repository config keys that make git run a program during the operations Director performs:
 * clean and smudge filters on add and checkout, merge drivers on merge, diff commands on diff.
 * Hooks and fsmonitor are switched off on every call instead, so repositories that set them
 * still work.
 */
const RUNS_A_PROGRAM =
  /^(filter\..+\.(clean|smudge|process)|merge\..+\.driver|diff\.external|diff\..+\.(command|textconv))$/i

/** Only the repository's own config is checked; the user's global config is theirs. */
const CHECKED_SCOPES = new Set(['local', 'worktree'])

export class UnsafeConfigError extends Error {
  constructor(readonly keys: string[]) {
    super(
      `The repository config names programs git would run for Director: ${keys.join(', ')}. ` +
        'Remove them from the repository config (they still work from your global config).'
    )
    this.name = 'UnsafeConfigError'
  }
}

/** Refuses to go on when the repository config names a program git would run. */
export async function assertSafeConfig(git: Git, cwd: string): Promise<void> {
  const listed = await git.text(cwd, ['config', '--list', '--show-scope', '--name-only'])
  const keys = listed
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([scope, key]) => scope && key && CHECKED_SCOPES.has(scope) && RUNS_A_PROGRAM.test(key))
    .map(([, key]) => key as string)
  if (keys.length > 0) {
    throw new UnsafeConfigError([...new Set(keys)])
  }
}
