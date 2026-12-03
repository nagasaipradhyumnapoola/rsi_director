import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { MIGRATIONS } from './schema.js'

export type Row = Record<string, SQLOutputValue>
export type Clock = { now(): Date }

export const systemClock: Clock = { now: () => new Date() }

/** A clock tests move by hand. */
export function manualClock(start = '2026-12-03T00:00:00.000Z') {
  let current = new Date(start).getTime()
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms
    }
  }
}

/**
 * One profile's database. Only the engine writes it, inside `tx`, so every change is atomic and a
 * crash leaves either all of a step or none of it.
 */
export class DirectorDb {
  private readonly db: DatabaseSync
  private depth = 0

  constructor(
    path: string,
    readonly clock: Clock = systemClock
  ) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA synchronous = FULL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.migrate()
  }

  now(): string {
    return this.clock.now().toISOString()
  }

  /** Runs `fn` atomically. Nested calls join the outer transaction through a savepoint. */
  tx<T>(fn: () => T): T {
    const savepoint = `sp${this.depth}`
    this.db.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
    this.depth += 1
    let result: T
    try {
      result = fn()
    } catch (error) {
      this.depth -= 1
      this.db.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)
      throw error
    }
    this.depth -= 1
    this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
    return result
  }

  run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...params).changes)
  }

  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params)
  }

  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params)
  }

  close(): void {
    this.db.close()
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const row = this.get("SELECT value FROM meta WHERE key = 'schema'")
    const applied = row ? Number(row.value) : 0
    if (applied > MIGRATIONS.length) {
      throw new Error(
        `This profile's database is schema ${applied}; this Director knows ${MIGRATIONS.length}. Update Director.`
      )
    }
    for (let version = applied; version < MIGRATIONS.length; version++) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[version] as string)
        this.run(
          "INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          String(version + 1)
        )
      })
    }
  }
}

export function text(row: Row, column: string): string {
  const value = row[column]
  if (typeof value !== 'string') {
    throw new Error(`Column ${column} is not text`)
  }
  return value
}

export function optText(row: Row, column: string): string | null {
  const value = row[column]
  return value === null || value === undefined ? null : String(value)
}

export function num(row: Row, column: string): number {
  return Number(row[column])
}

export function optNum(row: Row, column: string): number | null {
  const value = row[column]
  return value === null || value === undefined ? null : Number(value)
}

export function json<T>(row: Row, column: string): T {
  return JSON.parse(text(row, column)) as T
}

export function optJson<T>(row: Row, column: string): T | null {
  const value = optText(row, column)
  return value === null ? null : (JSON.parse(value) as T)
}
