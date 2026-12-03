import type { Attempt, AttemptState, Task } from './contract.js'
import type { DirectorDb } from './db.js'
import type {
  ClaimResult,
  DispatchReceipt,
  DispatchRequest,
  ProviderEvent,
  QueryResult,
  ReconcileAction,
  SendTicket
} from './dispatch-contract.js'
import { budgetRoom, budgetStatus, reportedCost, settle, tokenCount } from './budget.js'
import { appendEvent, setMissionState, setTaskState } from './events.js'
import { findProject } from './projects.js'
import { retryOrFail, rollup } from './progress.js'
import { attemptsWhere, getAttempt, getMission, getTask, listTasks, newId } from './records.js'
import { dependencyCommits, readyTasks } from './scheduling.js'
import { checkAttempt, isAttemptTerminal, isMissionTerminal } from './transitions.js'

type Packs = Record<string, { id: string; text: string }>

function setAttempt(db: DirectorDb, attempt: Attempt, to: AttemptState, reason?: string): void {
  checkAttempt(attempt.state, to, `Attempt ${attempt.number} of ${attempt.taskKey}`)
  db.run(
    'UPDATE attempts SET state = ?, ended_at = ?, end_reason = COALESCE(?, end_reason) WHERE id = ?',
    to,
    isAttemptTerminal(to) ? db.now() : null,
    reason ?? null,
    attempt.id
  )
}

/**
 * Picks the next task that may start, reserves its turn and records the attempt, all at once.
 * The returned request is not yet sent: `beginSend` does that, so a crash in between leaves an
 * attempt that is sent later, never one sent twice.
 */
export function claimNext(db: DirectorDb, missionId: string, packs: Packs = {}): ClaimResult {
  return db.tx(() => {
    const mission = getMission(db, missionId)
    if (isMissionTerminal(mission.state) || mission.state === 'verifying') {
      return { kind: 'finished', reason: `the mission is ${mission.state}` }
    }
    if (mission.state === 'paused') {
      return { kind: 'paused', reason: 'the mission is paused' }
    }
    const tasks = listTasks(db, missionId)
    const failed = tasks.find((task) => task.state === 'failed')
    if (failed) {
      return { kind: 'idle', reason: `task ${failed.key} failed` }
    }
    const ready = readyTasks(tasks)
    if (ready.length === 0) {
      const busy = tasks.some((task) => ['running', 'candidate', 'verifying'].includes(task.state))
      return { kind: busy ? 'waiting' : 'idle', reason: 'no task is ready' }
    }
    const status = budgetStatus(db, missionId)
    if (status.activeWorkers >= mission.budget.maxParallelWorkers) {
      return { kind: 'waiting', reason: 'all workers are busy' }
    }
    const room = budgetRoom(status)
    if (room) {
      if (status.activeWorkers === 0 && mission.state !== 'blocked') {
        setMissionState(db, missionId, 'blocked', room)
      }
      return { kind: 'budget', reason: room }
    }
    const task = ready[0] as Task
    if (mission.state !== 'running') {
      setMissionState(db, missionId, 'running')
    }
    const project = findProject(db, mission.projectId)
    const count = db.get('SELECT COUNT(*) AS n FROM attempts WHERE task_id = ?', task.id)
    const number = Number(count?.n ?? 0) + 1
    const request: DispatchRequest = {
      operationId: newId('op', 32),
      missionId,
      taskKey: task.key,
      attempt: number,
      provider: mission.provider,
      providerOptions: mission.providerOptions,
      repoRoot: project.repoRoot,
      startCommit: mission.startCommit,
      baseCommits: dependencyCommits(tasks, task),
      goal: mission.goal,
      title: task.title,
      spec: task.spec,
      writeScope: task.writeScope,
      contextPack: packs[task.key] ?? null
    }
    db.run(
      `INSERT INTO attempts (id, mission_id, task_id, number, operation_id, provider, request,
         state, held, reserved_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'claimed', 1, ?, ?)`,
      newId('att'),
      missionId,
      task.id,
      number,
      request.operationId,
      mission.provider,
      JSON.stringify(request),
      mission.budget.estimatedUsdPerTurn,
      db.now()
    )
    setTaskState(db, task.id, 'running', `attempt ${number}`)
    appendEvent(db, {
      missionId,
      type: 'attempt.claimed',
      payload: { task: task.key, attempt: number, operationId: request.operationId }
    })
    return { kind: 'claimed', request }
  })
}

/**
 * Marks an attempt as being sent and hands back its request. Only a claimed attempt is sent, or
 * one the provider has proven it never received (`verifiedNotFound`); anything else is refused,
 * which is what keeps a request from reaching a provider twice.
 */
export function beginSend(
  db: DirectorDb,
  operationId: string,
  verifiedNotFound = false
): SendTicket {
  return db.tx(() => {
    const attempt = getAttempt(db, operationId)
    const resendable =
      verifiedNotFound && (attempt.state === 'sending' || attempt.state === 'unknown')
    if (attempt.state !== 'claimed' && !resendable) {
      return { send: false, reason: `the attempt is ${attempt.state}` }
    }
    const mission = getMission(db, attempt.missionId)
    if (mission.state === 'paused' && attempt.state === 'claimed') {
      return { send: false, reason: 'the mission is paused' }
    }
    if (mission.state === 'cancelled') {
      return { send: false, reason: 'the mission is cancelled' }
    }
    if (attempt.state !== 'sending') {
      setAttempt(db, attempt, 'sending')
    }
    db.run('UPDATE attempts SET send_count = send_count + 1 WHERE id = ?', attempt.id)
    appendEvent(db, {
      missionId: attempt.missionId,
      type: 'dispatch.sending',
      payload: { task: attempt.taskKey, attempt: attempt.number, send: attempt.sendCount + 1 }
    })
    const row = db.get('SELECT request FROM attempts WHERE id = ?', attempt.id)
    return { send: true, request: JSON.parse(String(row?.request)) as DispatchRequest }
  })
}

export function recordReceipt(db: DirectorDb, operationId: string, receipt: DispatchReceipt): void {
  db.tx(() => {
    const attempt = getAttempt(db, operationId)
    db.run('UPDATE attempts SET receipt = ? WHERE id = ?', JSON.stringify(receipt), attempt.id)
    if (attempt.state === 'sending' || attempt.state === 'unknown') {
      setAttempt(db, attempt, 'accepted')
      appendEvent(db, {
        missionId: attempt.missionId,
        type: 'dispatch.accepted',
        payload: { task: attempt.taskKey, attempt: attempt.number }
      })
    }
  })
}

/** Records a provider event once, however often it is delivered. Returns false for a repeat. */
export function ingestEvent(db: DirectorDb, event: ProviderEvent): boolean {
  return db.tx(() => {
    const attempt = getAttempt(db, event.operationId)
    const { operationId: _op, eventId: _id, kind, ...details } = event
    const seq = appendEvent(db, {
      missionId: attempt.missionId,
      type: `provider.${kind}`,
      source: attempt.provider,
      payload: { task: attempt.taskKey, attempt: attempt.number, ...details },
      dedupeKey: `${event.operationId}:${event.eventId}`
    })
    if (seq === null) {
      return false
    }
    if (isAttemptTerminal(attempt.state)) {
      return true
    }
    switch (event.kind) {
      case 'started':
        if (attempt.state !== 'running') {
          setAttempt(db, attempt, 'running')
        }
        break
      case 'progress':
        break
      case 'usage':
        db.run(
          `UPDATE attempts SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
             reported_usd = CASE WHEN ? IS NULL THEN reported_usd ELSE COALESCE(reported_usd, 0) + ? END
           WHERE id = ?`,
          tokenCount(event.inputTokens),
          tokenCount(event.outputTokens),
          reportedCost(event.costUsd),
          reportedCost(event.costUsd),
          attempt.id
        )
        break
      case 'completed':
        endAttempt(db, attempt, 'completed', 'completed')
        db.run(
          'UPDATE tasks SET handoff = ? WHERE id = ?',
          JSON.stringify(event.handoff),
          attempt.taskId
        )
        if (getTask(db, attempt.taskId).state === 'running') {
          setTaskState(db, attempt.taskId, 'candidate')
        }
        rollup(db, attempt.missionId)
        break
      case 'failed':
        endAttempt(db, attempt, 'failed', event.reason)
        rollup(db, attempt.missionId)
        break
    }
    return true
  })
}

function endAttempt(db: DirectorDb, attempt: Attempt, to: 'completed' | 'failed', reason: string) {
  setAttempt(db, attempt, to, reason)
  settle(db, getAttempt(db, attempt.operationId), true)
  const task = getTask(db, attempt.taskId)
  if (to === 'failed' && task.state === 'running') {
    retryOrFail(db, task, `attempt ${attempt.number} failed: ${reason}`)
  }
}

/**
 * Settles what a lost reply left open, from the provider's own answer. Returns 'resend' only when
 * the provider proved it never received the request; 'wait' while it cannot say.
 */
export function reconcile(
  db: DirectorDb,
  operationId: string,
  result: QueryResult
): ReconcileAction {
  return db.tx(() => {
    const attempt = getAttempt(db, operationId)
    if (isAttemptTerminal(attempt.state) || attempt.state === 'claimed') {
      return 'none'
    }
    const note = (outcome: string) =>
      appendEvent(db, {
        missionId: attempt.missionId,
        type: 'dispatch.reconciled',
        payload: { task: attempt.taskKey, attempt: attempt.number, outcome }
      })
    switch (result.status) {
      case 'not_found':
        if (attempt.state === 'sending' || attempt.state === 'unknown') {
          note('never received')
          return 'resend'
        }
        note('lost after it was accepted')
        endAttempt(db, attempt, 'failed', 'the provider lost the run')
        rollup(db, attempt.missionId)
        return 'none'
      case 'unknown':
        if (attempt.state !== 'unknown') {
          setAttempt(db, attempt, 'unknown', result.reason)
          note(`unknown: ${result.reason}`)
        }
        return 'wait'
      case 'accepted':
      case 'running':
        if (attempt.state === 'sending' || attempt.state === 'unknown') {
          setAttempt(db, attempt, result.status)
          note(result.status)
        }
        return 'none'
      case 'completed':
      case 'failed':
        // The provider finished; its final event arrives through the adapter's replay.
        return 'none'
    }
  })
}

/** Attempts whose outcome a restart must confirm with the provider. */
export function dispatchesToReconcile(db: DirectorDb): Attempt[] {
  return attemptsWhere(db, "a.state IN ('sending', 'unknown', 'accepted', 'running')")
}

/** Attempts claimed but never sent, such as after a crash or a pause. */
export function unsentDispatches(db: DirectorDb, missionId: string): Attempt[] {
  return attemptsWhere(db, "a.mission_id = ? AND a.state = 'claimed'", missionId)
}
