export const SQLITE_MIGRATIONS = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  latest_version TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  is_demo_fixture INTEGER NOT NULL DEFAULT 0,
  risk_class TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  version TEXT NOT NULL,
  changelog TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE,
  UNIQUE(skill_id, version)
);

CREATE TABLE IF NOT EXISTS skill_dependencies (
  skill_id TEXT NOT NULL,
  depends_on_skill_id TEXT NOT NULL,
  version_range TEXT NOT NULL,
  optional INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (skill_id, depends_on_skill_id),
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS benchmark_suites (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  eval_config_version TEXT NOT NULL,
  suite_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE TABLE IF NOT EXISTS evaluation_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  skill_id TEXT NOT NULL,
  skill_version TEXT NOT NULL,
  benchmark_id TEXT NOT NULL,
  benchmark_version TEXT NOT NULL,
  eval_config_version TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  sandbox_mode TEXT NOT NULL,
  pass_rate REAL NOT NULL,
  correctness REAL NOT NULL,
  reliability REAL NOT NULL,
  safety REAL NOT NULL,
  latency_ms REAL NOT NULL,
  composite_score REAL NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS import_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  source_type TEXT NOT NULL,
  source_label TEXT NOT NULL,
  repository_url TEXT,
  files_scanned INTEGER NOT NULL,
  proposed_count INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skills_category ON skills(category);
CREATE INDEX IF NOT EXISTS idx_skills_workspace ON skills(workspace_id);
CREATE INDEX IF NOT EXISTS idx_evals_skill_created ON evaluation_runs(skill_id, created_at DESC);
`;
