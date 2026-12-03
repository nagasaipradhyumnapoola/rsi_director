export { assertSafeConfig, UnsafeConfigError } from './config-guard.js'
export { Git, GitError, type GitCall, type GitOptions } from './git.js'
export {
  addWorktree,
  candidateRef,
  commitCandidate,
  headCommit,
  MergeConflictError,
  removeWorktree,
  repoRoot,
  worktreePath,
  type Candidate,
  type Worktree,
  type WorktreeSpec
} from './worktrees.js'
