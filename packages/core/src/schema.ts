/**
 * Schema migrations, applied in order. A released migration never changes; add a new one.
 * JSON columns hold values the engine wrote and validated itself.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    repo_root TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE missions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    goal TEXT NOT NULL,
    outcomes TEXT NOT NULL,
    provider TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    state TEXT NOT NULL,
    state_reason TEXT,
    start_commit TEXT,
    budget TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT
  );
  CREATE INDEX missions_by_state ON missions(state);

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id),
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    spec TEXT NOT NULL,
    depends_on TEXT NOT NULL,
    write_scope TEXT NOT NULL,
    state TEXT NOT NULL,
    state_reason TEXT,
    handoff TEXT,
    position INTEGER NOT NULL,
    UNIQUE (mission_id, key)
  );

  CREATE TABLE attempts (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    number INTEGER NOT NULL,
    operation_id TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    request TEXT NOT NULL,
    state TEXT NOT NULL,
    send_count INTEGER NOT NULL DEFAULT 0,
    receipt TEXT,
    held INTEGER NOT NULL,
    reserved_usd REAL NOT NULL,
    reported_usd REAL,
    charged_usd REAL,
    charged_turn INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    ended_at TEXT,
    end_reason TEXT,
    UNIQUE (task_id, number)
  );
  CREATE INDEX attempts_by_mission ON attempts(mission_id, held);

  CREATE TABLE events (
    mission_id TEXT NOT NULL REFERENCES missions(id),
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    source TEXT NOT NULL,
    payload TEXT NOT NULL,
    at TEXT NOT NULL,
    dedupe_key TEXT UNIQUE,
    PRIMARY KEY (mission_id, seq)
  );

  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id),
    action TEXT NOT NULL,
    subject TEXT NOT NULL,
    subject_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT
  );
  `,
  // Provider-specific settings for a mission, such as a scripted run's outcomes or a model name.
  `
  ALTER TABLE missions ADD COLUMN provider_options TEXT NOT NULL DEFAULT '{}';
  `,
  // Each project's evaluator, set only by a person, and its checks' results at each mission start.
  `
  CREATE TABLE evaluators (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    config TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
  );

  CREATE TABLE baselines (
    mission_id TEXT NOT NULL REFERENCES missions(id),
    check_name TEXT NOT NULL,
    passed INTEGER NOT NULL,
    PRIMARY KEY (mission_id, check_name)
  );
  `,
  // Project memory. Proposed entries come from missions and enter no prompt until a person
  // accepts them; forgotten ones stay for the record.
  `
  CREATE TABLE memory_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    state TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT,
    replaced_by TEXT
  );

  CREATE INDEX memory_by_project ON memory_entries(project_id, state);
  `,
  // Self-improvement: policy versions, the reasoner's settings and runs, and what it proposed.
  // A proposal changes nothing until a person accepts it, and a candidate runs nothing until a
  // person promotes it or starts a mission under it.
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
  );

  CREATE TABLE policy_versions (
    id TEXT PRIMARY KEY,
    parent TEXT,
    policy TEXT NOT NULL,
    state TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    promoted_at TEXT,
    promoted_by TEXT
  );

  CREATE TABLE reasoner_runs (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id),
    digest_hash TEXT NOT NULL UNIQUE,
    route TEXT NOT NULL,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    usd REAL NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE INDEX reasoner_runs_by_start ON reasoner_runs(started_at);

  CREATE TABLE proposals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES reasoner_runs(id),
    mission_id TEXT NOT NULL REFERENCES missions(id),
    summary TEXT NOT NULL,
    rationale TEXT NOT NULL,
    patch TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT,
    policy_version TEXT
  );
  CREATE INDEX proposals_by_state ON proposals(state);
  `
]
