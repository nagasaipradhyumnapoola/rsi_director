import { basename, isAbsolute, resolve } from 'node:path'
import type { Project } from './contract.js'
import type { DirectorDb } from './db.js'
import { invalid, notFound } from './errors.js'
import { newId, projectFrom } from './records.js'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function sameRoot(path: string): string {
  const full = resolve(path)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/** Registers a repository, or returns it if already registered. Names are unique per profile. */
export function registerProject(db: DirectorDb, repoRoot: string, name?: string): Project {
  if (!isAbsolute(repoRoot)) {
    throw invalid(`The repository path must be absolute, not ${repoRoot}.`)
  }
  const root = resolve(repoRoot)
  const existing = listProjects(db).find((project) => sameRoot(project.repoRoot) === sameRoot(root))
  if (existing) {
    return existing
  }
  const wanted = name ?? (basename(root).replace(/[^A-Za-z0-9._-]/g, '-') || 'project')
  if (!NAME.test(wanted)) {
    throw invalid(`Project names use letters, digits, dot, dash and underscore: ${wanted}.`)
  }
  let candidate = wanted
  for (let n = 2; db.get('SELECT 1 FROM projects WHERE name = ?', candidate); n++) {
    if (name) {
      throw invalid(`A project named ${name} already exists.`)
    }
    candidate = `${wanted}-${n}`
  }
  const project: Project = {
    id: newId('prj'),
    name: candidate,
    repoRoot: root,
    createdAt: db.now()
  }
  db.run(
    'INSERT INTO projects (id, name, repo_root, created_at) VALUES (?, ?, ?, ?)',
    project.id,
    project.name,
    project.repoRoot,
    project.createdAt
  )
  return project
}

export function listProjects(db: DirectorDb): Project[] {
  return db.all('SELECT * FROM projects ORDER BY created_at, name').map(projectFrom)
}

/** Finds a project by ID or name. */
export function findProject(db: DirectorDb, ref: string): Project {
  const row = db.get('SELECT * FROM projects WHERE id = ? OR name = ?', ref, ref)
  if (!row) {
    throw notFound(`No project ${ref}. Run director project list to see projects.`)
  }
  return projectFrom(row)
}
