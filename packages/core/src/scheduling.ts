import type { Task } from './contract.js'

const norm = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')

/** Two scopes overlap when either contains the other. An empty scope means the whole repo. */
export function scopesOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) {
    return true
  }
  return a.some((x) =>
    b.some((y) => {
      const [p, q] = [norm(x), norm(y)]
      return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`)
    })
  )
}

/** Pending tasks whose dependencies passed and whose write scope no running task touches. */
export function readyTasks(tasks: Task[]): Task[] {
  const passed = new Set(tasks.filter((task) => task.state === 'passed').map((task) => task.key))
  const running = tasks.filter((task) => task.state === 'running')
  return tasks.filter(
    (task) =>
      task.state === 'pending' &&
      task.dependsOn.every((dep) => passed.has(dep)) &&
      !running.some((other) => scopesOverlap(task.writeScope, other.writeScope))
  )
}

/** The candidate commits of a task's dependencies, in the order the task names them. */
export function dependencyCommits(tasks: Task[], task: Task): string[] {
  const byKey = new Map(tasks.map((item) => [item.key, item]))
  return task.dependsOn.flatMap((key) => {
    const version = byKey.get(key)?.handoff?.candidateVersion
    return version ? [version] : []
  })
}
