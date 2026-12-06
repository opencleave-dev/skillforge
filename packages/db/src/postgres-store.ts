import { Pool } from "pg";
import {
  BENCHMARK_SUITES,
  SEEDED_DEMO_SKILLS,
  buildDependencyGraph,
  createStaticOnlyStatus,
  evaluateSkillPackage,
  validateSkillPackage,
  type BenchmarkSuite,
  type DependencyGraphReport,
  type EvaluationReport,
  type EvaluationTrendPoint,
  type RepoAnalysisReport,
  type SkillCatalogRecord,
  type SkillPackage,
  type SkillVersionRecord,
  type ValidationResult,
  type WorkspaceRecord,
} from "@skillforge/core";
import {
  SqliteSkillStore,
  filterAndSortCatalogRecords,
  normalizeWorkspaceId,
  type ImportHistoryEntry,
  type SkillListFilter,
  type SkillStore,
} from "./store.js";

export const POSTGRES_MIGRATIONS = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  latest_version TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  is_demo_fixture BOOLEAN NOT NULL DEFAULT FALSE,
  risk_class TEXT NOT NULL,
  manifest_json JSONB NOT NULL,
  validation_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE skills ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  changelog TEXT NOT NULL,
  manifest_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE(skill_id, version)
);

CREATE TABLE IF NOT EXISTS skill_dependencies (
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  depends_on_skill_id TEXT NOT NULL,
  version_range TEXT NOT NULL,
  optional BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (skill_id, depends_on_skill_id)
);

CREATE TABLE IF NOT EXISTS benchmark_suites (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  eval_config_version TEXT NOT NULL,
  suite_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE TABLE IF NOT EXISTS evaluation_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  skill_version TEXT NOT NULL,
  benchmark_id TEXT NOT NULL,
  benchmark_version TEXT NOT NULL,
  eval_config_version TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  sandbox_mode TEXT NOT NULL,
  pass_rate DOUBLE PRECISION NOT NULL,
  correctness DOUBLE PRECISION NOT NULL,
  reliability DOUBLE PRECISION NOT NULL,
  safety DOUBLE PRECISION NOT NULL,
  latency_ms DOUBLE PRECISION NOT NULL,
  composite_score DOUBLE PRECISION NOT NULL,
  report_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE evaluation_runs ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

CREATE TABLE IF NOT EXISTS import_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  source_type TEXT NOT NULL,
  source_label TEXT NOT NULL,
  repository_url TEXT,
  files_scanned INTEGER NOT NULL,
  proposed_count INTEGER NOT NULL,
  report_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE import_records ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';
`;

export interface PgQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface PgClientLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>>;
  release(): void;
}

export interface PgPoolLike {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<T>>;
  connect?(): Promise<PgClientLike>;
  end(): Promise<void>;
}

export interface AsyncSkillStore {
  readonly driver: "sqlite" | "postgres";
  init(): Promise<void>;
  seedIfEmpty(): Promise<void>;
  listWorkspaces(): Promise<WorkspaceRecord[]>;
  createWorkspace(id: string, name: string, description?: string): Promise<WorkspaceRecord>;
  listSkills(filter?: SkillListFilter): Promise<SkillCatalogRecord[]>;
  getSkill(id: string, workspaceId?: string): Promise<SkillCatalogRecord | null>;
  upsertSkill(
    pkg: SkillPackage,
    options?: { changelog?: string; workspaceId?: string },
  ): Promise<SkillCatalogRecord>;
  deleteSkill(id: string): Promise<boolean>;
  listVersions(skillId: string): Promise<SkillVersionRecord[]>;
  getVersion(skillId: string, version: string): Promise<SkillVersionRecord | null>;
  listBenchmarkSuites(): Promise<BenchmarkSuite[]>;
  saveEvaluationRun(report: EvaluationReport, workspaceId?: string): Promise<void>;
  listEvaluations(skillId?: string, workspaceId?: string): Promise<EvaluationReport[]>;
  getEvaluationById(id: string): Promise<EvaluationReport | null>;
  getEvaluationTrends(skillId?: string, workspaceId?: string): Promise<EvaluationTrendPoint[]>;
  saveImportRecord(report: RepoAnalysisReport, workspaceId?: string): Promise<ImportHistoryEntry>;
  listImportRecords(limit?: number, workspaceId?: string): Promise<ImportHistoryEntry[]>;
  getDependencyGraph(workspaceId?: string): Promise<DependencyGraphReport>;
  close(): Promise<void>;
}

function parseJsonColumn<T>(val: unknown): T {
  return (typeof val === "string" ? JSON.parse(val) : val) as T;
}

/**
 * Multi-writer PostgreSQL SkillStore adapter for distributed deployments.
 */
export class PostgresSkillStore implements AsyncSkillStore {
  readonly driver = "postgres" as const;
  private readonly pool: PgPoolLike;

  constructor(connectionStringOrPool: string | PgPoolLike) {
    this.pool =
      typeof connectionStringOrPool === "string"
        ? (new Pool({ connectionString: connectionStringOrPool }) as unknown as PgPoolLike)
        : connectionStringOrPool;
  }

  async init(): Promise<void> {
    await this.pool.query(POSTGRES_MIGRATIONS);
    await this.pool.query(
      `INSERT INTO workspaces (id, name, description, created_at)
       VALUES ('default', 'Default Workspace', 'Primary SkillForge skill catalog and evaluation workspace.', $1)
       ON CONFLICT (id) DO NOTHING`,
      [new Date().toISOString()],
    );
  }

  async listWorkspaces(): Promise<WorkspaceRecord[]> {
    const res = await this.pool.query<{
      id: string;
      name: string;
      description: string;
      created_at: string;
      skill_count: string | number;
    }>(
      `SELECT w.id, w.name, w.description, w.created_at, COUNT(s.id) AS skill_count
       FROM workspaces w
       LEFT JOIN skills s ON s.workspace_id = w.id
       GROUP BY w.id, w.name, w.description, w.created_at
       ORDER BY CASE WHEN w.id = 'default' THEN 0 ELSE 1 END, w.created_at ASC`,
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      createdAt: String(r.created_at),
      skillCount: Number(r.skill_count ?? 0),
    }));
  }

  async createWorkspace(
    id: string,
    name: string,
    description: string = "",
  ): Promise<WorkspaceRecord> {
    const cleanId = normalizeWorkspaceId(id);
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO workspaces (id, name, description, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
      [cleanId, name.trim() || cleanId, description.trim(), now],
    );
    const all = await this.listWorkspaces();
    return all.find((w) => w.id === cleanId)!;
  }

  async seedIfEmpty(): Promise<void> {
    const suiteCnt = await this.pool.query<{ cnt: string | number }>(
      "SELECT COUNT(*) AS cnt FROM benchmark_suites",
    );
    if (Number(suiteCnt.rows[0]?.cnt ?? 0) === 0) {
      const now = new Date().toISOString();
      for (const suite of BENCHMARK_SUITES) {
        await this.pool.query(
          `INSERT INTO benchmark_suites (id, version, name, description, eval_config_version, suite_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           ON CONFLICT (id, version) DO NOTHING`,
          [
            suite.id,
            suite.version,
            suite.name,
            suite.description,
            suite.evalConfigVersion,
            JSON.stringify(suite),
            now,
          ],
        );
      }
    }

    const skillCnt = await this.pool.query<{ cnt: string | number }>(
      "SELECT COUNT(*) AS cnt FROM skills",
    );
    if (Number(skillCnt.rows[0]?.cnt ?? 0) === 0) {
      const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));
      const staticStatus = createStaticOnlyStatus(
        "Initial catalog seed evaluation executed in static-only deterministic mode.",
      );
      for (const skill of SEEDED_DEMO_SKILLS) {
        await this.upsertSkill(skill, {
          changelog: "Initial seeded demo fixture release.",
          versionMapOverride: versionMap,
        });
        const report = evaluateSkillPackage(skill, {
          benchmarkId: BENCHMARK_SUITES[0]!.id,
          seed: 42,
          sandboxStatus: staticStatus,
          existingSkillVersions: versionMap,
        });
        await this.saveEvaluationRun(report);
      }
    }
  }

  private async getVersionMap(): Promise<Record<string, string>> {
    const res = await this.pool.query<{ id: string; latest_version: string }>(
      "SELECT id, latest_version FROM skills",
    );
    return Object.fromEntries(res.rows.map((r) => [r.id, r.latest_version]));
  }

  private async getLatestEvaluation(skillId: string): Promise<EvaluationReport | undefined> {
    const res = await this.pool.query<{ report_json: unknown }>(
      "SELECT report_json FROM evaluation_runs WHERE skill_id = $1 ORDER BY created_at DESC LIMIT 1",
      [skillId],
    );
    const row = res.rows[0];
    return row ? parseJsonColumn<EvaluationReport>(row.report_json) : undefined;
  }

  private async getVersionCount(skillId: string): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      "SELECT COUNT(*) AS cnt FROM skill_versions WHERE skill_id = $1",
      [skillId],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async listSkills(filter: SkillListFilter = {}): Promise<SkillCatalogRecord[]> {
    const hasWs = Boolean(filter.workspaceId && filter.workspaceId !== "all");
    const [skillsRes, latestEvalRes, versionCountRes] = await Promise.all([
      hasWs
        ? this.pool.query<{
            id: string;
            manifest_json: unknown;
            validation_json: unknown;
            created_at: string;
            updated_at: string;
          }>(
            "SELECT id, manifest_json, validation_json, created_at, updated_at FROM skills WHERE workspace_id = $1 ORDER BY updated_at DESC",
            [normalizeWorkspaceId(filter.workspaceId)],
          )
        : this.pool.query<{
            id: string;
            manifest_json: unknown;
            validation_json: unknown;
            created_at: string;
            updated_at: string;
          }>(
            "SELECT id, manifest_json, validation_json, created_at, updated_at FROM skills ORDER BY updated_at DESC",
          ),
      this.pool.query<{ skill_id: string; report_json: unknown }>(
        "SELECT DISTINCT ON (skill_id) skill_id, report_json FROM evaluation_runs ORDER BY skill_id, created_at DESC",
      ),
      this.pool.query<{ skill_id: string; cnt: string | number }>(
        "SELECT skill_id, COUNT(*) AS cnt FROM skill_versions GROUP BY skill_id",
      ),
    ]);

    const latestBySkill = new Map<string, EvaluationReport>(
      latestEvalRes.rows.map((r) => [r.skill_id, parseJsonColumn<EvaluationReport>(r.report_json)]),
    );
    const versionCountBySkill = new Map<string, number>(
      versionCountRes.rows.map((r) => [r.skill_id, Number(r.cnt ?? 0)]),
    );

    const records: SkillCatalogRecord[] = skillsRes.rows.map((row) => ({
      skill: parseJsonColumn<SkillPackage>(row.manifest_json),
      validation: parseJsonColumn<ValidationResult>(row.validation_json),
      latestEvaluation: latestBySkill.get(row.id),
      versionCount: versionCountBySkill.get(row.id) ?? 0,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));

    return filterAndSortCatalogRecords(records, filter);
  }

  async getSkill(id: string, workspaceId?: string): Promise<SkillCatalogRecord | null> {
    const res = workspaceId
      ? await this.pool.query<{
          id: string;
          manifest_json: unknown;
          validation_json: unknown;
          created_at: string;
          updated_at: string;
        }>(
          "SELECT id, manifest_json, validation_json, created_at, updated_at FROM skills WHERE id = $1 AND workspace_id = $2",
          [id, normalizeWorkspaceId(workspaceId)],
        )
      : await this.pool.query<{
          id: string;
          manifest_json: unknown;
          validation_json: unknown;
          created_at: string;
          updated_at: string;
        }>(
          "SELECT id, manifest_json, validation_json, created_at, updated_at FROM skills WHERE id = $1",
          [id],
        );
    const row = res.rows[0];
    if (!row) return null;
    return {
      skill: parseJsonColumn<SkillPackage>(row.manifest_json),
      validation: parseJsonColumn<ValidationResult>(row.validation_json),
      latestEvaluation: await this.getLatestEvaluation(row.id),
      versionCount: await this.getVersionCount(row.id),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async upsertSkill(
    pkg: SkillPackage,
    options: {
      changelog?: string;
      versionMapOverride?: Record<string, string>;
      workspaceId?: string;
    } = {},
  ): Promise<SkillCatalogRecord> {
    const workspaceId = normalizeWorkspaceId(options.workspaceId);
    const versionMap = options.versionMapOverride ?? {
      ...(await this.getVersionMap()),
      [pkg.id]: pkg.version,
    };
    const validation = validateSkillPackage(pkg, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });
    const now = new Date().toISOString();

    const client = this.pool.connect ? await this.pool.connect() : null;
    const executor = client ?? this.pool;

    await executor.query("BEGIN");
    try {
      await executor.query(
        `INSERT INTO workspaces (id, name, description, created_at) VALUES ($1, $2, '', $3) ON CONFLICT (id) DO NOTHING`,
        [workspaceId, workspaceId === "default" ? "Default Workspace" : workspaceId, now],
      );
      await executor.query(
        `INSERT INTO skills
         (id, workspace_id, name, latest_version, category, description, is_demo_fixture, risk_class, manifest_json, validation_json, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           latest_version = EXCLUDED.latest_version,
           category = EXCLUDED.category,
           description = EXCLUDED.description,
           is_demo_fixture = EXCLUDED.is_demo_fixture,
           risk_class = EXCLUDED.risk_class,
           manifest_json = EXCLUDED.manifest_json,
           validation_json = EXCLUDED.validation_json,
           updated_at = EXCLUDED.updated_at`,
        [
          pkg.id,
          workspaceId,
          pkg.name,
          pkg.version,
          pkg.category,
          pkg.description,
          Boolean(pkg.isDemoFixture),
          pkg.permissions.riskClass,
          JSON.stringify(pkg),
          JSON.stringify(validation),
          now,
          now,
        ],
      );

      await executor.query(
        `INSERT INTO skill_versions (id, skill_id, version, changelog, manifest_json, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (skill_id, version) DO UPDATE SET
           changelog = EXCLUDED.changelog,
           manifest_json = EXCLUDED.manifest_json`,
        [
          `${pkg.id}@${pkg.version}`,
          pkg.id,
          pkg.version,
          options.changelog ?? `Updated manifest to version ${pkg.version}.`,
          JSON.stringify(pkg),
          now,
        ],
      );

      await executor.query("DELETE FROM skill_dependencies WHERE skill_id = $1", [pkg.id]);
      for (const dep of pkg.dependencies) {
        await executor.query(
          `INSERT INTO skill_dependencies (skill_id, depends_on_skill_id, version_range, optional)
           VALUES ($1, $2, $3, $4)`,
          [pkg.id, dep.skillId, dep.versionRange, Boolean(dep.optional)],
        );
      }
      await executor.query("COMMIT");
    } catch (err) {
      await executor.query("ROLLBACK");
      throw err;
    } finally {
      client?.release();
    }

    return (await this.getSkill(pkg.id))!;
  }

  async deleteSkill(id: string): Promise<boolean> {
    const res = await this.pool.query("DELETE FROM skills WHERE id = $1", [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async listVersions(skillId: string): Promise<SkillVersionRecord[]> {
    const res = await this.pool.query<{
      id: string;
      skill_id: string;
      version: string;
      changelog: string;
      manifest_json: unknown;
      created_at: string;
    }>(
      "SELECT id, skill_id, version, changelog, manifest_json, created_at FROM skill_versions WHERE skill_id = $1 ORDER BY created_at DESC",
      [skillId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      skillId: r.skill_id,
      version: r.version,
      changelog: r.changelog,
      manifest: parseJsonColumn<SkillPackage>(r.manifest_json),
      createdAt: String(r.created_at),
    }));
  }

  async getVersion(skillId: string, version: string): Promise<SkillVersionRecord | null> {
    const res = await this.pool.query<{
      id: string;
      skill_id: string;
      version: string;
      changelog: string;
      manifest_json: unknown;
      created_at: string;
    }>(
      "SELECT id, skill_id, version, changelog, manifest_json, created_at FROM skill_versions WHERE skill_id = $1 AND version = $2",
      [skillId, version],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      skillId: r.skill_id,
      version: r.version,
      changelog: r.changelog,
      manifest: parseJsonColumn<SkillPackage>(r.manifest_json),
      createdAt: String(r.created_at),
    };
  }

  async listBenchmarkSuites(): Promise<BenchmarkSuite[]> {
    const res = await this.pool.query<{ suite_json: unknown }>(
      "SELECT suite_json FROM benchmark_suites ORDER BY id ASC, version DESC",
    );
    return res.rows.map((r) => parseJsonColumn<BenchmarkSuite>(r.suite_json));
  }

  async saveEvaluationRun(report: EvaluationReport, workspaceId?: string): Promise<void> {
    const ws = normalizeWorkspaceId(workspaceId);
    await this.pool.query(
      `INSERT INTO evaluation_runs
       (id, workspace_id, skill_id, skill_version, benchmark_id, benchmark_version, eval_config_version, adapter_id, sandbox_mode, pass_rate, correctness, reliability, safety, latency_ms, composite_score, report_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
      [
        report.id,
        ws,
        report.skillId,
        report.skillVersion,
        report.benchmarkId,
        report.benchmarkVersion,
        report.evalConfigVersion,
        report.adapterId,
        report.sandboxMode,
        report.metrics.passRate,
        report.metrics.correctness,
        report.metrics.reliability,
        report.metrics.safety,
        report.metrics.latencyMs,
        report.metrics.compositeScore,
        JSON.stringify(report),
        report.createdAt,
      ],
    );
  }

  async getEvaluationById(id: string): Promise<EvaluationReport | null> {
    const res = await this.pool.query<{ report_json: unknown }>(
      "SELECT report_json FROM evaluation_runs WHERE id = $1",
      [id],
    );
    const row = res.rows[0];
    return row ? parseJsonColumn<EvaluationReport>(row.report_json) : null;
  }

  async listEvaluations(skillId?: string, workspaceId?: string): Promise<EvaluationReport[]> {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    const res =
      skillId && hasWs
        ? await this.pool.query<{ report_json: unknown }>(
            "SELECT report_json FROM evaluation_runs WHERE skill_id = $1 AND workspace_id = $2 ORDER BY created_at DESC LIMIT 50",
            [skillId, normalizeWorkspaceId(workspaceId)],
          )
        : skillId
          ? await this.pool.query<{ report_json: unknown }>(
              "SELECT report_json FROM evaluation_runs WHERE skill_id = $1 ORDER BY created_at DESC LIMIT 50",
              [skillId],
            )
          : hasWs
            ? await this.pool.query<{ report_json: unknown }>(
                "SELECT report_json FROM evaluation_runs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100",
                [normalizeWorkspaceId(workspaceId)],
              )
            : await this.pool.query<{ report_json: unknown }>(
                "SELECT report_json FROM evaluation_runs ORDER BY created_at DESC LIMIT 100",
              );
    return res.rows.map((r) => parseJsonColumn<EvaluationReport>(r.report_json));
  }

  async getEvaluationTrends(
    skillId?: string,
    workspaceId?: string,
  ): Promise<EvaluationTrendPoint[]> {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    type PgTrendRow = {
      id: string;
      skill_id: string;
      skill_version: string;
      benchmark_id: string;
      composite_score: number;
      pass_rate: number;
      safety: number;
      reliability: number;
      latency_ms: number;
      report_json: unknown;
      created_at: string;
    };
    const res =
      skillId && hasWs
        ? await this.pool.query<PgTrendRow>(
            `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
             FROM evaluation_runs WHERE skill_id = $1 AND workspace_id = $2 ORDER BY created_at ASC LIMIT 60`,
            [skillId, normalizeWorkspaceId(workspaceId)],
          )
        : skillId
          ? await this.pool.query<PgTrendRow>(
              `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
               FROM evaluation_runs WHERE skill_id = $1 ORDER BY created_at ASC LIMIT 60`,
              [skillId],
            )
          : hasWs
            ? await this.pool.query<PgTrendRow>(
                `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
                 FROM evaluation_runs WHERE workspace_id = $1 ORDER BY created_at ASC LIMIT 100`,
                [normalizeWorkspaceId(workspaceId)],
              )
            : await this.pool.query<PgTrendRow>(
                `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
                 FROM evaluation_runs ORDER BY created_at ASC LIMIT 100`,
              );

    return res.rows.map((r) => {
      const parsed = parseJsonColumn<EvaluationReport>(r.report_json);
      return {
        evaluationId: r.id,
        skillId: r.skill_id,
        skillVersion: r.skill_version,
        benchmarkId: r.benchmark_id,
        compositeScore: Number(r.composite_score),
        passRate: Number(r.pass_rate),
        safety: Number(r.safety),
        reliability: Number(r.reliability),
        latencyMs: Number(r.latency_ms),
        adapterMode: parsed.adapterMode ?? "deterministic-builtin",
        createdAt: String(r.created_at),
      };
    });
  }

  async saveImportRecord(
    report: RepoAnalysisReport,
    workspaceId?: string,
  ): Promise<ImportHistoryEntry> {
    const id = `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const createdAt = new Date().toISOString();
    const ws = normalizeWorkspaceId(workspaceId);
    await this.pool.query(
      `INSERT INTO import_records
       (id, workspace_id, source_type, source_label, repository_url, files_scanned, proposed_count, report_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        id,
        ws,
        report.sourceType,
        report.sourceLabel,
        report.repositoryUrl ?? null,
        report.filesScanned,
        report.proposedSkills.length,
        JSON.stringify(report),
        createdAt,
      ],
    );
    return {
      id,
      sourceType: report.sourceType,
      sourceLabel: report.sourceLabel,
      repositoryUrl: report.repositoryUrl,
      filesScanned: report.filesScanned,
      proposedCount: report.proposedSkills.length,
      createdAt,
      report,
    };
  }

  async listImportRecords(limit: number = 20, workspaceId?: string): Promise<ImportHistoryEntry[]> {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    type PgImportRow = {
      id: string;
      source_type: RepoAnalysisReport["sourceType"];
      source_label: string;
      repository_url: string | null;
      files_scanned: number;
      proposed_count: number;
      report_json: unknown;
      created_at: string;
    };
    const res = hasWs
      ? await this.pool.query<PgImportRow>(
          "SELECT * FROM import_records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2",
          [normalizeWorkspaceId(workspaceId), limit],
        )
      : await this.pool.query<PgImportRow>(
          "SELECT * FROM import_records ORDER BY created_at DESC LIMIT $1",
          [limit],
        );

    return res.rows.map((r) => ({
      id: r.id,
      sourceType: r.source_type,
      sourceLabel: r.source_label,
      repositoryUrl: r.repository_url ?? undefined,
      filesScanned: Number(r.files_scanned),
      proposedCount: Number(r.proposed_count),
      createdAt: String(r.created_at),
      report: parseJsonColumn<RepoAnalysisReport>(r.report_json),
    }));
  }

  async getDependencyGraph(workspaceId?: string): Promise<DependencyGraphReport> {
    const res =
      workspaceId && workspaceId !== "all"
        ? await this.pool.query<{ manifest_json: unknown }>(
            "SELECT manifest_json FROM skills WHERE workspace_id = $1 ORDER BY id ASC",
            [normalizeWorkspaceId(workspaceId)],
          )
        : await this.pool.query<{ manifest_json: unknown }>(
            "SELECT manifest_json FROM skills ORDER BY id ASC",
          );
    const skills = res.rows.map((r) => parseJsonColumn<SkillPackage>(r.manifest_json));
    return buildDependencyGraph(skills);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function wrapSyncStoreAsAsync(syncStore: SkillStore): AsyncSkillStore {
  return {
    driver: "sqlite",
    init: async () => {},
    seedIfEmpty: async () => syncStore.seedIfEmpty(),
    listWorkspaces: async () => syncStore.listWorkspaces(),
    createWorkspace: async (id, name, desc) => syncStore.createWorkspace(id, name, desc),
    listSkills: async (f) => syncStore.listSkills(f),
    getSkill: async (id, ws) => syncStore.getSkill(id, ws),
    upsertSkill: async (pkg, opts) => syncStore.upsertSkill(pkg, opts),
    deleteSkill: async (id) => syncStore.deleteSkill(id),
    listVersions: async (id) => syncStore.listVersions(id),
    getVersion: async (id, v) => syncStore.getVersion(id, v),
    listBenchmarkSuites: async () => syncStore.listBenchmarkSuites(),
    saveEvaluationRun: async (r, ws) => syncStore.saveEvaluationRun(r, ws),
    listEvaluations: async (id, ws) => syncStore.listEvaluations(id, ws),
    getEvaluationById: async (id) => syncStore.getEvaluationById(id),
    getEvaluationTrends: async (id, ws) => syncStore.getEvaluationTrends(id, ws),
    saveImportRecord: async (r, ws) => syncStore.saveImportRecord(r, ws),
    listImportRecords: async (l, ws) => syncStore.listImportRecords(l, ws),
    getDependencyGraph: async (ws) => syncStore.getDependencyGraph(ws),
    close: async () => syncStore.close(),
  };
}

/**
 * Selects PostgreSQL when DATABASE_URL is a postgres connection string, otherwise defaults to SQLite.
 */
export async function createAsyncSkillStoreFromEnv(
  env: Record<string, string | undefined> = process.env,
  fallbackDbPath: string = "./data/skillforge.db",
): Promise<AsyncSkillStore> {
  const dbUrl = env.DATABASE_URL?.trim();
  if (dbUrl && /^postgres(ql)?:\/\//i.test(dbUrl)) {
    const pgStore = new PostgresSkillStore(dbUrl);
    await pgStore.init();
    return pgStore;
  }
  const sqlite = new SqliteSkillStore(env.SKILLFORGE_DB_PATH ?? fallbackDbPath);
  return wrapSyncStoreAsAsync(sqlite);
}
