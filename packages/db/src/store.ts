import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  type RiskClass,
  type SkillCatalogRecord,
  type SkillCategory,
  type SkillPackage,
  type SkillVersionRecord,
  type ValidationResult,
  type WorkspaceRecord,
} from "@skillforge/core";
import { SQLITE_MIGRATIONS } from "./schema.js";

export interface SkillListFilter {
  search?: string;
  category?: SkillCategory | "all";
  risk?: RiskClass | "all";
  runtime?: string;
  sort?: "composite" | "safety" | "reliability" | "updated" | "name";
  workspaceId?: string;
}

export function normalizeWorkspaceId(workspaceId?: string): string {
  const clean = workspaceId?.trim().toLowerCase() || "default";
  if (!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]?$/.test(clean)) {
    throw new Error(
      `Invalid workspace ID '${workspaceId}'. Use lowercase letters, digits, and hyphens.`,
    );
  }
  return clean;
}

export function filterAndSortCatalogRecords(
  input: SkillCatalogRecord[],
  filter: SkillListFilter = {},
): SkillCatalogRecord[] {
  let records = [...input];

  if (filter.search && filter.search.trim().length > 0) {
    const q = filter.search.trim().toLowerCase();
    records = records.filter((r) => {
      const s = r.skill;
      return (
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.keywords ?? []).some((k) => k.toLowerCase().includes(q))
      );
    });
  }

  if (filter.category && filter.category !== "all") {
    records = records.filter((r) => r.skill.category === filter.category);
  }

  if (filter.risk && filter.risk !== "all") {
    records = records.filter((r) => r.skill.permissions.riskClass === filter.risk);
  }

  if (filter.runtime && filter.runtime !== "all") {
    records = records.filter((r) =>
      r.skill.compatibility.runtimes.includes(
        filter.runtime as SkillPackage["compatibility"]["runtimes"][number],
      ),
    );
  }

  const sortMode = filter.sort ?? "composite";
  records.sort((a, b) => {
    if (sortMode === "name") {
      return a.skill.name.localeCompare(b.skill.name);
    }
    if (sortMode === "updated") {
      return b.updatedAt.localeCompare(a.updatedAt);
    }
    if (sortMode === "safety") {
      return (b.latestEvaluation?.metrics.safety ?? 0) - (a.latestEvaluation?.metrics.safety ?? 0);
    }
    if (sortMode === "reliability") {
      return (
        (b.latestEvaluation?.metrics.reliability ?? 0) -
        (a.latestEvaluation?.metrics.reliability ?? 0)
      );
    }
    return (
      (b.latestEvaluation?.metrics.compositeScore ?? 0) -
      (a.latestEvaluation?.metrics.compositeScore ?? 0)
    );
  });

  return records;
}

export interface ImportHistoryEntry {
  id: string;
  sourceType: RepoAnalysisReport["sourceType"];
  sourceLabel: string;
  repositoryUrl?: string;
  filesScanned: number;
  proposedCount: number;
  createdAt: string;
  report: RepoAnalysisReport;
}

export interface SkillStore {
  seedIfEmpty(): void;
  listWorkspaces(): WorkspaceRecord[];
  createWorkspace(id: string, name: string, description?: string): WorkspaceRecord;
  listSkills(filter?: SkillListFilter): SkillCatalogRecord[];
  getSkill(id: string, workspaceId?: string): SkillCatalogRecord | null;
  upsertSkill(
    pkg: SkillPackage,
    options?: { changelog?: string; workspaceId?: string },
  ): SkillCatalogRecord;
  deleteSkill(id: string): boolean;
  listVersions(skillId: string): SkillVersionRecord[];
  getVersion(skillId: string, version: string): SkillVersionRecord | null;
  listBenchmarkSuites(): BenchmarkSuite[];
  saveEvaluationRun(report: EvaluationReport, workspaceId?: string): void;
  listEvaluations(skillId?: string, workspaceId?: string): EvaluationReport[];
  getEvaluationById(id: string): EvaluationReport | null;
  getEvaluationTrends(skillId?: string, workspaceId?: string): EvaluationTrendPoint[];
  saveImportRecord(report: RepoAnalysisReport, workspaceId?: string): ImportHistoryEntry;
  listImportRecords(limit?: number, workspaceId?: string): ImportHistoryEntry[];
  getDependencyGraph(workspaceId?: string): DependencyGraphReport;
  close(): void;
}

export class SqliteSkillStore implements SkillStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = ":memory:") {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SQLITE_MIGRATIONS);
    this.ensureV3Columns();
    this.ensureDefaultWorkspace();
  }

  private ensureV3Columns(): void {
    const tables = ["skills", "evaluation_runs", "import_records"];
    for (const tbl of tables) {
      const cols = this.db.prepare(`PRAGMA table_info(${tbl})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === "workspace_id")) {
        this.db.exec(`ALTER TABLE ${tbl} ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'`);
      }
    }
  }

  private ensureDefaultWorkspace(): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO workspaces (id, name, description, created_at)
         VALUES ('default', 'Default Workspace', 'Primary SkillForge skill catalog and evaluation workspace.', ?)`,
      )
      .run(now);
  }

  listWorkspaces(): WorkspaceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT w.id, w.name, w.description, w.created_at, COUNT(s.id) AS skill_count
         FROM workspaces w
         LEFT JOIN skills s ON s.workspace_id = w.id
         GROUP BY w.id
         ORDER BY CASE WHEN w.id = 'default' THEN 0 ELSE 1 END, w.created_at ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      description: string;
      created_at: string;
      skill_count: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      createdAt: r.created_at,
      skillCount: r.skill_count,
    }));
  }

  createWorkspace(id: string, name: string, description: string = ""): WorkspaceRecord {
    const cleanId = normalizeWorkspaceId(id);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, description, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description`,
      )
      .run(cleanId, name.trim() || cleanId, description.trim(), now);
    return this.listWorkspaces().find((w) => w.id === cleanId)!;
  }

  seedIfEmpty(): void {
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM benchmark_suites").get() as {
      cnt: number;
    };

    if (countRow.cnt === 0) {
      const insertBench = this.db.prepare(`
        INSERT OR IGNORE INTO benchmark_suites
        (id, version, name, description, eval_config_version, suite_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const now = new Date().toISOString();
      for (const suite of BENCHMARK_SUITES) {
        insertBench.run(
          suite.id,
          suite.version,
          suite.name,
          suite.description,
          suite.evalConfigVersion,
          JSON.stringify(suite),
          now,
        );
      }
    }

    const skillCount = this.db.prepare("SELECT COUNT(*) AS cnt FROM skills").get() as {
      cnt: number;
    };

    if (skillCount.cnt === 0) {
      const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));
      const staticStatus = createStaticOnlyStatus(
        "Initial catalog seed evaluation executed in static-only deterministic mode.",
      );
      for (const skill of SEEDED_DEMO_SKILLS) {
        this.upsertSkill(skill, {
          changelog: "Initial seeded demo fixture release.",
          versionMapOverride: versionMap,
        });
        const report = evaluateSkillPackage(skill, {
          benchmarkId: BENCHMARK_SUITES[0]!.id,
          seed: 42,
          sandboxStatus: staticStatus,
          existingSkillVersions: versionMap,
        });
        this.saveEvaluationRun(report);
      }
    }
  }

  private getVersionMap(): Record<string, string> {
    const rows = this.db.prepare("SELECT id, latest_version FROM skills").all() as Array<{
      id: string;
      latest_version: string;
    }>;
    return Object.fromEntries(rows.map((r) => [r.id, r.latest_version]));
  }

  private getLatestEvaluation(skillId: string): EvaluationReport | undefined {
    const row = this.db
      .prepare(
        "SELECT report_json FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(skillId) as { report_json: string } | undefined;
    if (!row) return undefined;
    return JSON.parse(row.report_json) as EvaluationReport;
  }

  private getVersionCount(skillId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM skill_versions WHERE skill_id = ?")
      .get(skillId) as { cnt: number };
    return row.cnt;
  }

  listSkills(filter: SkillListFilter = {}): SkillCatalogRecord[] {
    const hasWs = Boolean(filter.workspaceId && filter.workspaceId !== "all");
    const ws = hasWs ? normalizeWorkspaceId(filter.workspaceId) : null;
    const rows = ws
      ? (this.db
          .prepare("SELECT * FROM skills WHERE workspace_id = ? ORDER BY updated_at DESC")
          .all(ws) as Array<{
          id: string;
          manifest_json: string;
          validation_json: string;
          created_at: string;
          updated_at: string;
        }>)
      : (this.db.prepare("SELECT * FROM skills ORDER BY updated_at DESC").all() as Array<{
          id: string;
          manifest_json: string;
          validation_json: string;
          created_at: string;
          updated_at: string;
        }>);

    if (rows.length === 0) return [];

    // Batch latest evaluations and version counts to avoid 2N+1 per-skill queries.
    const evalRows = ws
      ? (this.db
          .prepare(
            "SELECT skill_id, report_json FROM evaluation_runs WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC",
          )
          .all(ws) as Array<{ skill_id: string; report_json: string }>)
      : (this.db
          .prepare(
            "SELECT skill_id, report_json FROM evaluation_runs ORDER BY created_at DESC, rowid DESC",
          )
          .all() as Array<{ skill_id: string; report_json: string }>);

    const latestEvalBySkill = new Map<string, EvaluationReport>();
    for (const er of evalRows) {
      if (!latestEvalBySkill.has(er.skill_id)) {
        latestEvalBySkill.set(er.skill_id, JSON.parse(er.report_json) as EvaluationReport);
      }
    }

    const versionRows = ws
      ? (this.db
          .prepare(
            `SELECT v.skill_id, COUNT(*) AS cnt
             FROM skill_versions v
             INNER JOIN skills s ON s.id = v.skill_id
             WHERE s.workspace_id = ?
             GROUP BY v.skill_id`,
          )
          .all(ws) as Array<{ skill_id: string; cnt: number }>)
      : (this.db
          .prepare("SELECT skill_id, COUNT(*) AS cnt FROM skill_versions GROUP BY skill_id")
          .all() as Array<{ skill_id: string; cnt: number }>);

    const versionCountBySkill = new Map<string, number>();
    for (const vr of versionRows) {
      versionCountBySkill.set(vr.skill_id, vr.cnt);
    }

    const records: SkillCatalogRecord[] = rows.map((row) => ({
      skill: JSON.parse(row.manifest_json) as SkillPackage,
      validation: JSON.parse(row.validation_json) as ValidationResult,
      latestEvaluation: latestEvalBySkill.get(row.id),
      versionCount: versionCountBySkill.get(row.id) ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return filterAndSortCatalogRecords(records, filter);
  }

  getSkill(id: string, workspaceId?: string): SkillCatalogRecord | null {
    const row = workspaceId
      ? (this.db
          .prepare("SELECT * FROM skills WHERE id = ? AND workspace_id = ?")
          .get(id, normalizeWorkspaceId(workspaceId)) as
          | {
              id: string;
              manifest_json: string;
              validation_json: string;
              created_at: string;
              updated_at: string;
            }
          | undefined)
      : (this.db.prepare("SELECT * FROM skills WHERE id = ?").get(id) as
          | {
              id: string;
              manifest_json: string;
              validation_json: string;
              created_at: string;
              updated_at: string;
            }
          | undefined);

    if (!row) return null;
    return {
      skill: JSON.parse(row.manifest_json) as SkillPackage,
      validation: JSON.parse(row.validation_json) as ValidationResult,
      latestEvaluation: this.getLatestEvaluation(row.id),
      versionCount: this.getVersionCount(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  upsertSkill(
    pkg: SkillPackage,
    options: {
      changelog?: string;
      versionMapOverride?: Record<string, string>;
      workspaceId?: string;
    } = {},
  ): SkillCatalogRecord {
    const workspaceId = normalizeWorkspaceId(options.workspaceId);
    const existingWs = this.db
      .prepare("SELECT workspace_id, created_at FROM skills WHERE id = ?")
      .get(pkg.id) as { workspace_id?: string; created_at: string } | undefined;

    if (
      existingWs &&
      options.workspaceId &&
      existingWs.workspace_id &&
      existingWs.workspace_id !== workspaceId
    ) {
      throw new Error(
        `Skill '${pkg.id}' already belongs to workspace '${existingWs.workspace_id}'. Use a distinct skill ID in workspace '${workspaceId}'.`,
      );
    }

    const versionMap = options.versionMapOverride ?? {
      ...this.getVersionMap(),
      [pkg.id]: pkg.version,
    };
    const validation = validateSkillPackage(pkg, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO workspaces (id, name, description, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(workspaceId, workspaceId === "default" ? "Default Workspace" : workspaceId, "", now);

    const createdAt = existingWs?.created_at ?? now;

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `
          INSERT INTO skills
          (id, workspace_id, name, latest_version, category, description, is_demo_fixture, risk_class, manifest_json, validation_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            latest_version = excluded.latest_version,
            category = excluded.category,
            description = excluded.description,
            is_demo_fixture = excluded.is_demo_fixture,
            risk_class = excluded.risk_class,
            manifest_json = excluded.manifest_json,
            validation_json = excluded.validation_json,
            updated_at = excluded.updated_at
        `,
        )
        .run(
          pkg.id,
          workspaceId,
          pkg.name,
          pkg.version,
          pkg.category,
          pkg.description,
          pkg.isDemoFixture ? 1 : 0,
          pkg.permissions.riskClass,
          JSON.stringify(pkg),
          JSON.stringify(validation),
          createdAt,
          now,
        );

      const versionRowId = `${pkg.id}@${pkg.version}`;
      this.db
        .prepare(
          `
          INSERT INTO skill_versions (id, skill_id, version, changelog, manifest_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(skill_id, version) DO UPDATE SET
            changelog = excluded.changelog,
            manifest_json = excluded.manifest_json
        `,
        )
        .run(
          versionRowId,
          pkg.id,
          pkg.version,
          options.changelog ?? `Updated manifest to version ${pkg.version}.`,
          JSON.stringify(pkg),
          now,
        );

      this.db.prepare("DELETE FROM skill_dependencies WHERE skill_id = ?").run(pkg.id);

      const insertDep = this.db.prepare(
        `
        INSERT INTO skill_dependencies (skill_id, depends_on_skill_id, version_range, optional)
        VALUES (?, ?, ?, ?)
      `,
      );
      for (const dep of pkg.dependencies) {
        insertDep.run(pkg.id, dep.skillId, dep.versionRange, dep.optional ? 1 : 0);
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return this.getSkill(pkg.id)!;
  }

  deleteSkill(id: string): boolean {
    const res = this.db.prepare("DELETE FROM skills WHERE id = ?").run(id);
    return res.changes > 0;
  }

  listVersions(skillId: string): SkillVersionRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, skill_id, version, changelog, manifest_json, created_at FROM skill_versions WHERE skill_id = ? ORDER BY created_at DESC, id DESC",
      )
      .all(skillId) as Array<{
      id: string;
      skill_id: string;
      version: string;
      changelog: string;
      manifest_json: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      skillId: r.skill_id,
      version: r.version,
      changelog: r.changelog,
      manifest: JSON.parse(r.manifest_json) as SkillPackage,
      createdAt: r.created_at,
    }));
  }

  getVersion(skillId: string, version: string): SkillVersionRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, skill_id, version, changelog, manifest_json, created_at FROM skill_versions WHERE skill_id = ? AND version = ?",
      )
      .get(skillId, version) as
      | {
          id: string;
          skill_id: string;
          version: string;
          changelog: string;
          manifest_json: string;
          created_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      skillId: row.skill_id,
      version: row.version,
      changelog: row.changelog,
      manifest: JSON.parse(row.manifest_json) as SkillPackage,
      createdAt: row.created_at,
    };
  }

  listBenchmarkSuites(): BenchmarkSuite[] {
    const rows = this.db
      .prepare("SELECT suite_json FROM benchmark_suites ORDER BY id ASC, version DESC")
      .all() as Array<{ suite_json: string }>;
    return rows.map((r) => JSON.parse(r.suite_json) as BenchmarkSuite);
  }

  saveEvaluationRun(report: EvaluationReport, workspaceId?: string): void {
    const ws = normalizeWorkspaceId(workspaceId);
    this.db
      .prepare(
        `
        INSERT INTO evaluation_runs
        (id, workspace_id, skill_id, skill_version, benchmark_id, benchmark_version, eval_config_version, adapter_id, sandbox_mode, pass_rate, correctness, reliability, safety, latency_ms, composite_score, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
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
      );
  }

  getEvaluationById(id: string): EvaluationReport | null {
    const row = this.db.prepare("SELECT report_json FROM evaluation_runs WHERE id = ?").get(id) as
      { report_json: string } | undefined;
    return row ? (JSON.parse(row.report_json) as EvaluationReport) : null;
  }

  listEvaluations(skillId?: string, workspaceId?: string): EvaluationReport[] {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    let rows: Array<{ report_json: string }>;
    if (skillId && hasWs) {
      rows = this.db
        .prepare(
          "SELECT report_json FROM evaluation_runs WHERE skill_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 50",
        )
        .all(skillId, normalizeWorkspaceId(workspaceId)) as Array<{ report_json: string }>;
    } else if (skillId) {
      rows = this.db
        .prepare(
          "SELECT report_json FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at DESC LIMIT 50",
        )
        .all(skillId) as Array<{ report_json: string }>;
    } else if (hasWs) {
      rows = this.db
        .prepare(
          "SELECT report_json FROM evaluation_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100",
        )
        .all(normalizeWorkspaceId(workspaceId)) as Array<{ report_json: string }>;
    } else {
      rows = this.db
        .prepare("SELECT report_json FROM evaluation_runs ORDER BY created_at DESC LIMIT 100")
        .all() as Array<{ report_json: string }>;
    }

    return rows.map((r) => JSON.parse(r.report_json) as EvaluationReport);
  }

  getEvaluationTrends(skillId?: string, workspaceId?: string): EvaluationTrendPoint[] {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    type TrendRow = {
      id: string;
      skill_id: string;
      skill_version: string;
      benchmark_id: string;
      composite_score: number;
      pass_rate: number;
      safety: number;
      reliability: number;
      latency_ms: number;
      report_json: string;
      created_at: string;
    };
    const rows =
      skillId && hasWs
        ? (this.db
            .prepare(
              `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
               FROM evaluation_runs WHERE skill_id = ? AND workspace_id = ? ORDER BY created_at ASC LIMIT 60`,
            )
            .all(skillId, normalizeWorkspaceId(workspaceId)) as TrendRow[])
        : skillId
          ? (this.db
              .prepare(
                `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
                 FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at ASC LIMIT 60`,
              )
              .all(skillId) as TrendRow[])
          : hasWs
            ? (this.db
                .prepare(
                  `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
                   FROM evaluation_runs WHERE workspace_id = ? ORDER BY created_at ASC LIMIT 100`,
                )
                .all(normalizeWorkspaceId(workspaceId)) as TrendRow[])
            : (this.db
                .prepare(
                  `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
                   FROM evaluation_runs ORDER BY created_at ASC LIMIT 100`,
                )
                .all() as TrendRow[]);

    return rows.map((r) => {
      const parsed = JSON.parse(r.report_json) as EvaluationReport;
      return {
        evaluationId: r.id,
        skillId: r.skill_id,
        skillVersion: r.skill_version,
        benchmarkId: r.benchmark_id,
        compositeScore: r.composite_score,
        passRate: r.pass_rate,
        safety: r.safety,
        reliability: r.reliability,
        latencyMs: r.latency_ms,
        adapterMode: parsed.adapterMode ?? "deterministic-builtin",
        createdAt: r.created_at,
      };
    });
  }

  saveImportRecord(report: RepoAnalysisReport, workspaceId?: string): ImportHistoryEntry {
    const id = `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const createdAt = new Date().toISOString();
    const ws = normalizeWorkspaceId(workspaceId);
    this.db
      .prepare(
        `
        INSERT INTO import_records
        (id, workspace_id, source_type, source_label, repository_url, files_scanned, proposed_count, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        id,
        ws,
        report.sourceType,
        report.sourceLabel,
        report.repositoryUrl ?? null,
        report.filesScanned,
        report.proposedSkills.length,
        JSON.stringify(report),
        createdAt,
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

  listImportRecords(limit: number = 20, workspaceId?: string): ImportHistoryEntry[] {
    const hasWs = Boolean(workspaceId && workspaceId !== "all");
    const rows = hasWs
      ? (this.db
          .prepare(
            "SELECT * FROM import_records WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
          )
          .all(normalizeWorkspaceId(workspaceId), limit) as Array<{
          id: string;
          source_type: RepoAnalysisReport["sourceType"];
          source_label: string;
          repository_url: string | null;
          files_scanned: number;
          proposed_count: number;
          report_json: string;
          created_at: string;
        }>)
      : (this.db
          .prepare("SELECT * FROM import_records ORDER BY created_at DESC LIMIT ?")
          .all(limit) as Array<{
          id: string;
          source_type: RepoAnalysisReport["sourceType"];
          source_label: string;
          repository_url: string | null;
          files_scanned: number;
          proposed_count: number;
          report_json: string;
          created_at: string;
        }>);

    return rows.map((r) => ({
      id: r.id,
      sourceType: r.source_type,
      sourceLabel: r.source_label,
      repositoryUrl: r.repository_url ?? undefined,
      filesScanned: r.files_scanned,
      proposedCount: r.proposed_count,
      createdAt: r.created_at,
      report: JSON.parse(r.report_json) as RepoAnalysisReport,
    }));
  }

  getDependencyGraph(workspaceId?: string): DependencyGraphReport {
    const rows =
      workspaceId && workspaceId !== "all"
        ? (this.db
            .prepare("SELECT manifest_json FROM skills WHERE workspace_id = ? ORDER BY id ASC")
            .all(normalizeWorkspaceId(workspaceId)) as Array<{ manifest_json: string }>)
        : (this.db.prepare("SELECT manifest_json FROM skills ORDER BY id ASC").all() as Array<{
            manifest_json: string;
          }>);
    const skills = rows.map((r) => JSON.parse(r.manifest_json) as SkillPackage);
    return buildDependencyGraph(skills);
  }

  close(): void {
    this.db.close();
  }
}
