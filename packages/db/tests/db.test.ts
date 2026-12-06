import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  POSTGRES_MIGRATIONS,
  PostgresSkillStore,
  SqliteSkillStore,
  createAsyncSkillStoreFromEnv,
  type PgPoolLike,
  type PgQueryResult,
} from "../src/index.js";
import { SEEDED_DEMO_SKILLS, createStaticOnlyStatus, evaluateSkillPackage } from "@skillforge/core";

describe("@skillforge/db SqliteSkillStore", () => {
  it("seeds 10 demo skills and 2 benchmark suites idempotently", () => {
    const store = new SqliteSkillStore(":memory:");
    store.seedIfEmpty();
    store.seedIfEmpty();

    const skills = store.listSkills();
    expect(skills).toHaveLength(10);
    expect(skills.every((r) => r.skill.isDemoFixture)).toBe(true);

    const suites = store.listBenchmarkSuites();
    expect(suites).toHaveLength(2);
    store.close();
  });

  it("persists version snapshots, filtering, sorting, and dependency graph across reopens", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillforge-db-"));
    const dbPath = path.join(tmpDir, "test.db");

    const store1 = new SqliteSkillStore(dbPath);
    store1.seedIfEmpty();

    const base = SEEDED_DEMO_SKILLS[0]!;
    const bumped = {
      ...base,
      version: "1.4.0",
      isDemoFixture: false,
      instructions: {
        ...base.instructions,
        markdown: `${base.instructions.markdown}\n- Version 1.4.0 addition.`,
      },
    };
    store1.upsertSkill(bumped, { changelog: "Bump to 1.4.0" });
    store1.close();

    // Reopen durable SQLite file
    const store2 = new SqliteSkillStore(dbPath);
    const loaded = store2.getSkill(base.id);
    expect(loaded).not.toBeNull();
    expect(loaded?.skill.version).toBe("1.4.0");
    expect(loaded?.versionCount).toBe(2);

    const versions = store2.listVersions(base.id);
    expect(versions.map((v) => v.version)).toContain("1.3.0");
    expect(versions.map((v) => v.version)).toContain("1.4.0");

    const securityFiltered = store2.listSkills({ category: "security" });
    expect(securityFiltered.every((r) => r.skill.category === "security")).toBe(true);

    const graph = store2.getDependencyGraph();
    expect(graph.healthy).toBe(true);
    expect(graph.nodes.some((n) => n.nodeType === "tool")).toBe(true);

    store2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("tracks chronological evaluation trends and defaults env factory to SQLite", async () => {
    const store = await createAsyncSkillStoreFromEnv({}, ":memory:");
    expect(store.driver).toBe("sqlite");
    await store.init();
    await store.seedIfEmpty();

    const skill = SEEDED_DEMO_SKILLS[0]!;
    const staticStatus = createStaticOnlyStatus("Static test evaluation");
    const run1 = {
      ...evaluateSkillPackage(skill, {
        benchmarkId: "core-skill-quality",
        seed: 1,
        sandboxStatus: staticStatus,
      }),
      id: "eval-trend-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const run2 = {
      ...evaluateSkillPackage(skill, {
        benchmarkId: "core-skill-quality",
        seed: 2,
        sandboxStatus: staticStatus,
      }),
      id: "eval-trend-2",
      createdAt: "2026-01-02T00:00:00.000Z",
    };
    await store.saveEvaluationRun(run2);
    await store.saveEvaluationRun(run1);

    const trends = await store.getEvaluationTrends(skill.id);
    expect(trends.some((t) => t.evaluationId === "eval-trend-1")).toBe(true);
    expect(trends.some((t) => t.evaluationId === "eval-trend-2")).toBe(true);
    const idx1 = trends.findIndex((t) => t.evaluationId === "eval-trend-1");
    const idx2 = trends.findIndex((t) => t.evaluationId === "eval-trend-2");
    expect(idx1).toBeLessThan(idx2);
    await store.close();
  });

  it("executes PostgresSkillStore queries, seeding, trends, and transactional rollbacks against PgPoolLike", async () => {
    interface MemDb {
      workspaces: Map<string, Record<string, unknown>>;
      skills: Map<string, Record<string, unknown>>;
      versions: Map<string, Record<string, unknown>>;
      deps: Array<{
        skill_id: string;
        depends_on_skill_id: string;
        version_range: string;
        optional: boolean;
      }>;
      suites: Map<string, Record<string, unknown>>;
      evals: Array<Record<string, unknown>>;
    }

    let state: MemDb = {
      workspaces: new Map(),
      skills: new Map(),
      versions: new Map(),
      deps: [],
      suites: new Map(),
      evals: [],
    };
    let txBackup: MemDb | null = null;
    let failNextDepInsert = false;
    let connectCalls = 0;
    let releasedClients = 0;
    const sqlLog: string[] = [];

    const cloneState = (src: MemDb): MemDb => ({
      workspaces: new Map(Array.from(src.workspaces.entries()).map(([k, v]) => [k, { ...v }])),
      skills: new Map(Array.from(src.skills.entries()).map(([k, v]) => [k, { ...v }])),
      versions: new Map(Array.from(src.versions.entries()).map(([k, v]) => [k, { ...v }])),
      deps: src.deps.map((d) => ({ ...d })),
      suites: new Map(Array.from(src.suites.entries()).map(([k, v]) => [k, { ...v }])),
      evals: src.evals.map((e) => ({ ...e })),
    });

    const mockPool: PgPoolLike = {
      async query<T = Record<string, unknown>>(
        text: string,
        values: unknown[] = [],
      ): Promise<PgQueryResult<T>> {
        const sql = text.trim();
        sqlLog.push(sql);

        if (sql.startsWith("CREATE TABLE")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith("INSERT INTO workspaces")) {
          if (sql.includes("'default'")) {
            if (!state.workspaces.has("default")) {
              state.workspaces.set("default", {
                id: "default",
                name: "Default Workspace",
                description: "Primary SkillForge skill catalog and evaluation workspace.",
                created_at: String(values[0]),
              });
            }
          } else {
            const [id, name, third, fourth] = values;
            const desc = sql.includes(", '', ") ? "" : String(third ?? "");
            const createdAt = sql.includes(", '', ") ? String(third) : String(fourth);
            if (!state.workspaces.has(String(id)) || !sql.includes("DO NOTHING")) {
              state.workspaces.set(String(id), {
                id,
                name,
                description: desc,
                created_at: createdAt,
              });
            }
          }
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("FROM workspaces w")) {
          const rows = Array.from(state.workspaces.values()).map((w) => ({
            ...w,
            skill_count: Array.from(state.skills.values()).filter((s) => s.workspace_id === w.id)
              .length,
          }));
          return { rows: rows as T[], rowCount: rows.length };
        }
        if (sql === "BEGIN") {
          txBackup = cloneState(state);
          return { rows: [], rowCount: 0 };
        }
        if (sql === "COMMIT") {
          txBackup = null;
          return { rows: [], rowCount: 0 };
        }
        if (sql === "ROLLBACK") {
          if (txBackup) {
            state = txBackup;
            txBackup = null;
          }
          return { rows: [], rowCount: 0 };
        }
        if (sql === "SELECT COUNT(*) AS cnt FROM benchmark_suites") {
          return { rows: [{ cnt: state.suites.size } as T], rowCount: 1 };
        }
        if (sql === "SELECT COUNT(*) AS cnt FROM skills") {
          return { rows: [{ cnt: state.skills.size } as T], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO benchmark_suites")) {
          const [id, version, name, description, evalCfg, suiteJson, createdAt] = values;
          state.suites.set(`${id}@${version}`, {
            id,
            version,
            name,
            description,
            eval_config_version: evalCfg,
            suite_json: suiteJson,
            created_at: createdAt,
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("SELECT suite_json FROM benchmark_suites")) {
          return {
            rows: Array.from(state.suites.values()).map((r) => ({ suite_json: r.suite_json }) as T),
            rowCount: state.suites.size,
          };
        }
        if (sql === "SELECT id, latest_version FROM skills") {
          return {
            rows: Array.from(state.skills.values()).map(
              (r) => ({ id: r.id, latest_version: r.latest_version }) as T,
            ),
            rowCount: state.skills.size,
          };
        }
        if (sql.startsWith("INSERT INTO skills")) {
          const [
            id,
            workspaceId,
            name,
            latestVersion,
            category,
            description,
            isDemo,
            riskClass,
            manifestJson,
            validationJson,
            createdAt,
            updatedAt,
          ] = values;
          const prev = state.skills.get(String(id));
          state.skills.set(String(id), {
            id,
            workspace_id: workspaceId,
            name,
            latest_version: latestVersion,
            category,
            description,
            is_demo_fixture: isDemo,
            risk_class: riskClass,
            manifest_json: manifestJson,
            validation_json: validationJson,
            created_at: prev?.created_at ?? createdAt,
            updated_at: updatedAt,
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO skill_versions")) {
          const [id, skillId, version, changelog, manifestJson, createdAt] = values;
          state.versions.set(`${skillId}@${version}`, {
            id,
            skill_id: skillId,
            version,
            changelog,
            manifest_json: manifestJson,
            created_at: createdAt,
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("DELETE FROM skill_dependencies")) {
          state.deps = state.deps.filter((d) => d.skill_id !== String(values[0]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO skill_dependencies")) {
          if (failNextDepInsert) {
            failNextDepInsert = false;
            throw new Error("Simulated Postgres constraint violation");
          }
          state.deps.push({
            skill_id: String(values[0]),
            depends_on_skill_id: String(values[1]),
            version_range: String(values[2]),
            optional: Boolean(values[3]),
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("DELETE FROM skills WHERE id = $1")) {
          const existed = state.skills.delete(String(values[0]));
          return { rows: [], rowCount: existed ? 1 : 0 };
        }
        if (sql.includes("FROM skills WHERE id = $1")) {
          const row = state.skills.get(String(values[0]));
          return { rows: row ? [row as T] : [], rowCount: row ? 1 : 0 };
        }
        if (sql === "SELECT manifest_json FROM skills ORDER BY id ASC") {
          const rows = Array.from(state.skills.values())
            .sort((a, b) => String(a.id).localeCompare(String(b.id)))
            .map((r) => ({ manifest_json: r.manifest_json }) as T);
          return { rows, rowCount: rows.length };
        }
        if (sql === "SELECT manifest_json FROM skills WHERE workspace_id = $1 ORDER BY id ASC") {
          const rows = Array.from(state.skills.values())
            .filter((r) => r.workspace_id === String(values[0]))
            .sort((a, b) => String(a.id).localeCompare(String(b.id)))
            .map((r) => ({ manifest_json: r.manifest_json }) as T);
          return { rows, rowCount: rows.length };
        }
        if (sql.includes("FROM skills WHERE workspace_id = $1 ORDER BY updated_at DESC")) {
          const rows = Array.from(state.skills.values()).filter(
            (r) => r.workspace_id === String(values[0]),
          ) as T[];
          return { rows, rowCount: rows.length };
        }
        if (sql.includes("FROM skills ORDER BY updated_at DESC")) {
          const rows = Array.from(state.skills.values()) as T[];
          return { rows, rowCount: rows.length };
        }
        if (sql.includes("DISTINCT ON (skill_id)")) {
          const seen = new Set<string>();
          const sorted = [...state.evals].sort((a, b) =>
            String(b.created_at).localeCompare(String(a.created_at)),
          );
          const rows: Array<Record<string, unknown>> = [];
          for (const e of sorted) {
            const sid = String(e.skill_id);
            if (!seen.has(sid)) {
              seen.add(sid);
              rows.push({ skill_id: sid, report_json: e.report_json });
            }
          }
          return { rows: rows as T[], rowCount: rows.length };
        }
        if (sql.includes("GROUP BY skill_id")) {
          const counts = new Map<string, number>();
          for (const v of state.versions.values()) {
            const sid = String(v.skill_id);
            counts.set(sid, (counts.get(sid) ?? 0) + 1);
          }
          const rows = Array.from(counts.entries()).map(([skill_id, cnt]) => ({ skill_id, cnt }));
          return { rows: rows as T[], rowCount: rows.length };
        }
        if (sql.includes("COUNT(*) AS cnt FROM skill_versions")) {
          const cnt = Array.from(state.versions.values()).filter(
            (v) => v.skill_id === String(values[0]),
          ).length;
          return { rows: [{ cnt } as T], rowCount: 1 };
        }
        if (sql.includes("FROM skill_versions WHERE skill_id = $1 ORDER BY created_at DESC")) {
          const rows = Array.from(state.versions.values()).filter(
            (v) => v.skill_id === String(values[0]),
          ) as T[];
          return { rows, rowCount: rows.length };
        }
        if (sql.startsWith("INSERT INTO evaluation_runs")) {
          const [
            id,
            workspaceId,
            skillId,
            skillVersion,
            benchmarkId,
            benchmarkVersion,
            evalCfg,
            adapterId,
            sandboxMode,
            passRate,
            correctness,
            reliability,
            safety,
            latencyMs,
            compositeScore,
            reportJson,
            createdAt,
          ] = values;
          state.evals.push({
            id,
            workspace_id: workspaceId,
            skill_id: skillId,
            skill_version: skillVersion,
            benchmark_id: benchmarkId,
            benchmark_version: benchmarkVersion,
            eval_config_version: evalCfg,
            adapter_id: adapterId,
            sandbox_mode: sandboxMode,
            pass_rate: passRate,
            correctness,
            reliability,
            safety,
            latency_ms: latencyMs,
            composite_score: compositeScore,
            report_json: reportJson,
            created_at: createdAt,
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql === "SELECT report_json FROM evaluation_runs WHERE id = $1") {
          const found = state.evals.find((e) => e.id === String(values[0]));
          return {
            rows: found ? [{ report_json: found.report_json } as T] : [],
            rowCount: found ? 1 : 0,
          };
        }
        if (
          sql.includes("FROM evaluation_runs WHERE skill_id = $1 ORDER BY created_at DESC LIMIT 1")
        ) {
          const matching = state.evals
            .filter((e) => e.skill_id === String(values[0]))
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
          return {
            rows: matching[0] ? [{ report_json: matching[0].report_json } as T] : [],
            rowCount: matching[0] ? 1 : 0,
          };
        }
        if (sql.includes("FROM evaluation_runs WHERE skill_id = $1 ORDER BY created_at ASC")) {
          const matching = state.evals
            .filter((e) => e.skill_id === String(values[0]))
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
          return { rows: matching as T[], rowCount: matching.length };
        }
        throw new Error(`Unexpected SQL in test mock: ${sql}`);
      },
      async connect() {
        connectCalls += 1;
        return {
          query: (text, values) => mockPool.query(text, values),
          release: () => {
            releasedClients += 1;
          },
        };
      },
      async end() {},
    };

    const pgStore = new PostgresSkillStore(mockPool);
    expect(pgStore.driver).toBe("postgres");
    await pgStore.init();
    expect(sqlLog[0]).toBe(POSTGRES_MIGRATIONS.trim());

    await pgStore.seedIfEmpty();
    expect((await pgStore.listBenchmarkSuites()).length).toBe(2);
    expect((await pgStore.listSkills()).length).toBe(10);

    const securityOnly = await pgStore.listSkills({ category: "security" });
    expect(securityOnly.length).toBeGreaterThan(0);
    expect(securityOnly.every((r) => r.skill.category === "security")).toBe(true);

    const first = SEEDED_DEMO_SKILLS[0]!;
    const bumped = { ...first, version: "1.9.0", isDemoFixture: false };
    await pgStore.upsertSkill(bumped, { changelog: "PG update" });
    expect((await pgStore.getSkill(first.id))?.skill.version).toBe("1.9.0");
    expect((await pgStore.listVersions(first.id)).map((v) => v.version)).toContain("1.9.0");
    expect((await pgStore.getEvaluationTrends(first.id)).length).toBeGreaterThanOrEqual(1);
    expect((await pgStore.getDependencyGraph()).healthy).toBe(true);

    // Transactional rollback preserves version 1.9.0 when dep insert throws
    failNextDepInsert = true;
    const failingUpdate = {
      ...bumped,
      version: "2.0.0",
      dependencies: [
        { skillId: SEEDED_DEMO_SKILLS[1]!.id, versionRange: "^1.0.0", optional: false },
      ],
    };
    await expect(pgStore.upsertSkill(failingUpdate)).rejects.toThrow(/Simulated Postgres/i);
    expect(sqlLog).toContain("ROLLBACK");
    expect((await pgStore.getSkill(first.id))?.skill.version).toBe("1.9.0");
    expect(connectCalls).toBeGreaterThanOrEqual(2);
    expect(releasedClients).toBe(connectCalls);

    expect(await pgStore.deleteSkill(first.id)).toBe(true);

    // V3 workspace isolation on PostgresSkillStore
    const pgWs = await pgStore.createWorkspace("staging", "Staging", "Pre-prod staging");
    expect(pgWs.id).toBe("staging");
    const wsList = await pgStore.listWorkspaces();
    expect(wsList.some((w) => w.id === "staging")).toBe(true);
    await pgStore.upsertSkill(
      { ...first, id: "pg-staging-skill", isDemoFixture: false },
      { workspaceId: "staging" },
    );
    expect((await pgStore.listSkills({ workspaceId: "staging" })).map((s) => s.skill.id)).toEqual([
      "pg-staging-skill",
    ]);

    await pgStore.close();
  });

  it("isolates SQLite workspaces cleanly and upgrades legacy V2 schema columns", () => {
    const store = new SqliteSkillStore(":memory:");
    store.seedIfEmpty();
    expect(store.listWorkspaces()[0]?.id).toBe("default");

    const ws = store.createWorkspace("team-sec", "Security Team", "Isolated security skills");
    expect(ws.id).toBe("team-sec");

    const base = SEEDED_DEMO_SKILLS[0]!;
    store.upsertSkill(
      { ...base, id: "team-sec-audit", isDemoFixture: false },
      { workspaceId: "team-sec" },
    );

    expect(store.listSkills({ workspaceId: "team-sec" }).map((r) => r.skill.id)).toEqual([
      "team-sec-audit",
    ]);
    expect(store.listSkills({ workspaceId: "default" })).toHaveLength(10);
    expect(() => store.upsertSkill(base, { workspaceId: "team-sec" })).toThrow(
      /already belongs to workspace/i,
    );

    const evals = store.listEvaluations(base.id, "default");
    expect(evals.length).toBeGreaterThanOrEqual(1);
    expect(store.getEvaluationById(evals[0]!.id)?.id).toBe(evals[0]!.id);

    // Verify batched listSkills() returns accurate versionCount and latest evaluation across updates
    store.upsertSkill(
      { ...base, version: "1.9.1" },
      { workspaceId: "default", changelog: "Patch" },
    );
    const latestTs = new Date().toISOString();
    const runOlder = { ...evals[0]!, id: "eval-batch-older", createdAt: latestTs };
    const runNewer = { ...evals[0]!, id: "eval-batch-newer", createdAt: latestTs };
    store.saveEvaluationRun(runOlder, "default");
    store.saveEvaluationRun(runNewer, "default");
    const defaultRecords = store.listSkills({ workspaceId: "default" });
    const baseRec = defaultRecords.find((r) => r.skill.id === base.id);
    expect(baseRec?.versionCount).toBe(2);
    expect(baseRec?.latestEvaluation?.id).toBe("eval-batch-newer");
    store.close();
  });
});
