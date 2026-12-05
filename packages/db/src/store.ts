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
} from "@skillforge/core";
import { SQLITE_MIGRATIONS } from "./schema.js";

export interface SkillListFilter {
  search?: string;
  category?: SkillCategory | "all";
  risk?: RiskClass | "all";
  runtime?: string;
  sort?: "composite" | "safety" | "reliability" | "updated" | "name";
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
  listSkills(filter?: SkillListFilter): SkillCatalogRecord[];
  getSkill(id: string): SkillCatalogRecord | null;
  upsertSkill(pkg: SkillPackage, options?: { changelog?: string }): SkillCatalogRecord;
  deleteSkill(id: string): boolean;
  listVersions(skillId: string): SkillVersionRecord[];
  getVersion(skillId: string, version: string): SkillVersionRecord | null;
  listBenchmarkSuites(): BenchmarkSuite[];
  saveEvaluationRun(report: EvaluationReport): void;
  listEvaluations(skillId?: string): EvaluationReport[];
  getEvaluationTrends(skillId?: string): EvaluationTrendPoint[];
  saveImportRecord(report: RepoAnalysisReport): ImportHistoryEntry;
  listImportRecords(limit?: number): ImportHistoryEntry[];
  getDependencyGraph(): DependencyGraphReport;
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
        "SELECT report_json FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at DESC LIMIT 1",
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
    const rows = this.db.prepare("SELECT * FROM skills ORDER BY updated_at DESC").all() as Array<{
      id: string;
      manifest_json: string;
      validation_json: string;
      created_at: string;
      updated_at: string;
    }>;

    let records: SkillCatalogRecord[] = rows.map((row) => ({
      skill: JSON.parse(row.manifest_json) as SkillPackage,
      validation: JSON.parse(row.validation_json) as ValidationResult,
      latestEvaluation: this.getLatestEvaluation(row.id),
      versionCount: this.getVersionCount(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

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
        return (
          (b.latestEvaluation?.metrics.safety ?? 0) - (a.latestEvaluation?.metrics.safety ?? 0)
        );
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

  getSkill(id: string): SkillCatalogRecord | null {
    const row = this.db.prepare("SELECT * FROM skills WHERE id = ?").get(id) as
      | {
          id: string;
          manifest_json: string;
          validation_json: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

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
    options: { changelog?: string; versionMapOverride?: Record<string, string> } = {},
  ): SkillCatalogRecord {
    const versionMap = options.versionMapOverride ?? {
      ...this.getVersionMap(),
      [pkg.id]: pkg.version,
    };
    const validation = validateSkillPackage(pkg, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT created_at FROM skills WHERE id = ?").get(pkg.id) as
      { created_at: string } | undefined;
    const createdAt = existing?.created_at ?? now;

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `
          INSERT INTO skills
          (id, name, latest_version, category, description, is_demo_fixture, risk_class, manifest_json, validation_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

  saveEvaluationRun(report: EvaluationReport): void {
    this.db
      .prepare(
        `
        INSERT INTO evaluation_runs
        (id, skill_id, skill_version, benchmark_id, benchmark_version, eval_config_version, adapter_id, sandbox_mode, pass_rate, correctness, reliability, safety, latency_ms, composite_score, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        report.id,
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

  listEvaluations(skillId?: string): EvaluationReport[] {
    const rows = skillId
      ? (this.db
          .prepare(
            "SELECT report_json FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at DESC LIMIT 50",
          )
          .all(skillId) as Array<{ report_json: string }>)
      : (this.db
          .prepare("SELECT report_json FROM evaluation_runs ORDER BY created_at DESC LIMIT 100")
          .all() as Array<{ report_json: string }>);

    return rows.map((r) => JSON.parse(r.report_json) as EvaluationReport);
  }

  getEvaluationTrends(skillId?: string): EvaluationTrendPoint[] {
    const rows = skillId
      ? (this.db
          .prepare(
            `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
             FROM evaluation_runs WHERE skill_id = ? ORDER BY created_at ASC LIMIT 60`,
          )
          .all(skillId) as Array<{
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
        }>)
      : (this.db
          .prepare(
            `SELECT id, skill_id, skill_version, benchmark_id, composite_score, pass_rate, safety, reliability, latency_ms, report_json, created_at
             FROM evaluation_runs ORDER BY created_at ASC LIMIT 100`,
          )
          .all() as Array<{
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
        }>);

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

  saveImportRecord(report: RepoAnalysisReport): ImportHistoryEntry {
    const id = `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `
        INSERT INTO import_records
        (id, source_type, source_label, repository_url, files_scanned, proposed_count, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        id,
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

  listImportRecords(limit: number = 20): ImportHistoryEntry[] {
    const rows = this.db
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
    }>;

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

  getDependencyGraph(): DependencyGraphReport {
    const rows = this.db
      .prepare("SELECT manifest_json FROM skills ORDER BY id ASC")
      .all() as Array<{ manifest_json: string }>;
    const skills = rows.map((r) => JSON.parse(r.manifest_json) as SkillPackage);
    return buildDependencyGraph(skills);
  }

  close(): void {
    this.db.close();
  }
}
