import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SEEDED_DEMO_SKILLS } from "@skillforge/core";
import { SqliteSkillStore } from "../src/index.js";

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
});
