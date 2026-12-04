import type { DirectorDb, Row } from './db.js'
import { DirectorError, invalid } from './errors.js'
import { newId } from './records.js'

export const ROUTE_KINDS = [
  'anthropic',
  'openai',
  'openai-compatible',
  'claude-code',
  'codex',
  'opencode'
] as const
export type RouteKind = (typeof ROUTE_KINDS)[number]

/** Which model the reasoner asks, and how. API routes use a key from the credential store. */
export type ReasonerRoute = {
  kind: RouteKind
  model: string
  /** For openai-compatible: the endpoint's base URL, https unless it is this machine. */
  baseUrl?: string
  /** For API routes, to turn reported tokens into dollars. */
  usdPerMillionInput?: number
  usdPerMillionOutput?: number
}

export type ReasonerConfig = {
  enabled: boolean
  route: ReasonerRoute
  /** Dollars the reasoner may spend per UTC day, across all runs. */
  dailyUsd: number
  /** Dollars reserved for one run; a run that cannot reserve this much does not start. */
  perRunUsd: number
  /** Output tokens one run may produce. */
  perRunOutputTokens: number
  /** Characters of mission digest one run sees. */
  digestChars: number
}

export const DEFAULT_REASONER: ReasonerConfig = {
  enabled: false,
  route: { kind: 'anthropic', model: 'claude-haiku-5-5' },
  dailyUsd: 0.5,
  perRunUsd: 0.05,
  perRunOutputTokens: 1_500,
  digestChars: 6_000
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/

function validateRoute(value: unknown): ReasonerRoute {
  const raw = (value ?? {}) as Record<string, unknown>
  if (!ROUTE_KINDS.includes(raw.kind as RouteKind)) {
    throw invalid(`A reasoner route is one of ${ROUTE_KINDS.join(', ')}.`)
  }
  if (typeof raw.model !== 'string' || !MODEL.test(raw.model)) {
    throw invalid('Name the reasoner model with letters, digits and . _ : / -.')
  }
  const route: ReasonerRoute = { kind: raw.kind as RouteKind, model: raw.model }
  if (route.kind === 'openai-compatible') {
    let url: URL
    try {
      url = new URL(String(raw.baseUrl))
    } catch {
      throw invalid('An openai-compatible route needs a baseUrl.')
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
      throw invalid('The reasoner sends keys only over https, or plain http to this machine.')
    }
    route.baseUrl = url.toString().replace(/\/$/, '')
  }
  for (const key of ['usdPerMillionInput', 'usdPerMillionOutput'] as const) {
    const price = raw[key]
    if (price !== undefined) {
      if (typeof price !== 'number' || price < 0 || price > 1_000) {
        throw invalid(`${key} is a price from 0 to 1000.`)
      }
      route[key] = price
    }
  }
  return route
}

const bounded = (value: unknown, name: string, min: number, max: number): number => {
  if (typeof value !== 'number' || !(value >= min) || value > max) {
    throw invalid(`${name} is a number from ${min} to ${max}.`)
  }
  return value
}

export function validateReasonerConfig(value: unknown): ReasonerConfig {
  const raw = { ...DEFAULT_REASONER, ...(value as Record<string, unknown>) }
  const config: ReasonerConfig = {
    enabled: raw.enabled === true,
    route: validateRoute(raw.route),
    dailyUsd: bounded(raw.dailyUsd, 'dailyUsd', 0, 100),
    perRunUsd: bounded(raw.perRunUsd, 'perRunUsd', 0.001, 10),
    perRunOutputTokens: Math.floor(
      bounded(raw.perRunOutputTokens, 'perRunOutputTokens', 100, 16_000)
    ),
    digestChars: Math.floor(bounded(raw.digestChars, 'digestChars', 1_000, 30_000))
  }
  if (config.perRunUsd > config.dailyUsd && config.enabled) {
    throw invalid('perRunUsd cannot be more than dailyUsd.')
  }
  return config
}

export function getReasonerConfig(db: DirectorDb): ReasonerConfig {
  const row = db.get(`SELECT value FROM settings WHERE key = 'reasoner'`)
  return row ? (JSON.parse(String(row.value)) as ReasonerConfig) : DEFAULT_REASONER
}

export function setReasonerConfig(db: DirectorDb, value: unknown, by: string): ReasonerConfig {
  const config = validateReasonerConfig(value)
  db.run(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('reasoner', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
    JSON.stringify(config),
    db.now(),
    by
  )
  return config
}

export type ReasonerRun = {
  id: string
  missionId: string
  digestHash: string
  route: string
  state: 'running' | 'done' | 'failed'
  startedAt: string
  endedAt: string | null
  inputTokens: number
  outputTokens: number
  usd: number
  error: string | null
}

function runFrom(row: Row): ReasonerRun {
  return {
    id: String(row.id),
    missionId: String(row.mission_id),
    digestHash: String(row.digest_hash),
    route: String(row.route),
    state: String(row.state) as ReasonerRun['state'],
    startedAt: String(row.started_at),
    endedAt: row.ended_at === null ? null : String(row.ended_at),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    usd: Number(row.usd),
    error: row.error === null ? null : String(row.error)
  }
}

/** Dollars spent or reserved since the start of this UTC day. */
export function spentToday(db: DirectorDb): number {
  const day = `${db.now().slice(0, 10)}T00:00:00.000Z`
  return Number(
    db.get(`SELECT COALESCE(SUM(usd), 0) AS usd FROM reasoner_runs WHERE started_at >= ?`, day)
      ?.usd ?? 0
  )
}

/**
 * Starts a run if this digest was never sent and today's limit has room for the run's reserve.
 * The reserve is booked now and replaced by the real cost when the run ends.
 */
export function beginReasonerRun(
  db: DirectorDb,
  missionId: string,
  digestHash: string,
  config: ReasonerConfig
): { run: ReasonerRun } | { skipped: string } {
  if (db.get('SELECT id FROM reasoner_runs WHERE digest_hash = ?', digestHash)) {
    return { skipped: 'the reasoner has already seen this digest' }
  }
  const spent = spentToday(db)
  if (spent + config.perRunUsd > config.dailyUsd) {
    return {
      skipped: `today's reasoner limit is reached ($${spent.toFixed(4)} of $${config.dailyUsd})`
    }
  }
  const id = newId('rsn')
  db.run(
    `INSERT INTO reasoner_runs (id, mission_id, digest_hash, route, state, started_at, usd)
     VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    id,
    missionId,
    digestHash,
    `${config.route.kind}:${config.route.model}`,
    db.now(),
    config.perRunUsd
  )
  return { run: getReasonerRun(db, id) }
}

export function getReasonerRun(db: DirectorDb, id: string): ReasonerRun {
  const row = db.get('SELECT * FROM reasoner_runs WHERE id = ?', id)
  if (!row) {
    throw new DirectorError('not_found', `No reasoner run ${id}.`)
  }
  return runFrom(row)
}

export function listReasonerRuns(db: DirectorDb, limit = 50): ReasonerRun[] {
  return db
    .all('SELECT * FROM reasoner_runs ORDER BY started_at DESC, rowid DESC LIMIT ?', limit)
    .map(runFrom)
}

/** Settles a run with what it really used. A failed run keeps its reserve unless told the cost. */
export function finishReasonerRun(
  db: DirectorDb,
  id: string,
  outcome: { inputTokens: number; outputTokens: number; usd: number | null; error?: string }
): ReasonerRun {
  const run = getReasonerRun(db, id)
  db.run(
    `UPDATE reasoner_runs SET state = ?, ended_at = ?, input_tokens = ?, output_tokens = ?,
       usd = ?, error = ? WHERE id = ?`,
    outcome.error ? 'failed' : 'done',
    db.now(),
    outcome.inputTokens,
    outcome.outputTokens,
    outcome.usd ?? run.usd,
    outcome.error?.slice(0, 1_000) ?? null,
    id
  )
  return getReasonerRun(db, id)
}
