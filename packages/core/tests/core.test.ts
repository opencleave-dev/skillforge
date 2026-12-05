import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  BENCHMARK_SUITES,
  SEEDED_DEMO_SKILLS,
  SKILLFORGE_PACKAGE_JSON_SCHEMA,
  analyzeRepositoryFiles,
  buildContainerRunPlan,
  buildDependencyGraph,
  describeModelAdapters,
  diffSkillPackages,
  evaluateSkillPackage,
  exportSkillForTarget,
  isSafeRelativePath,
  packSkillPackage,
  parseSkillMarkdown,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
} from "../src/index.js";
import { detectContainerRuntime, readSafeLocalDirectory } from "../src/node.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

describe("@skillforge/core validation & schema", () => {
  it("matches published schemas/skillforge-package.schema.json", () => {
    const schemaPath = path.join(repoRoot, "packages/core/schemas/skillforge-package.schema.json");
    const diskSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8")) as Record<string, unknown>;
    expect(diskSchema.$id).toBe(SKILLFORGE_PACKAGE_JSON_SCHEMA.$id);
    expect(diskSchema.required).toEqual(SKILLFORGE_PACKAGE_JSON_SCHEMA.required);
  });

  it("validates all 10 seeded demo skills across all 8 categories", () => {
    expect(SEEDED_DEMO_SKILLS.length).toBeGreaterThanOrEqual(8);
    const categories = new Set(SEEDED_DEMO_SKILLS.map((s) => s.category));
    expect(categories.size).toBe(8);

    const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));

    for (const skill of SEEDED_DEMO_SKILLS) {
      const result = validateSkillPackage(skill, {
        existingSkillVersions: versionMap,
        strictTestsRequired: true,
      });
      expect(result.valid, `Errors for ${skill.id}: ${JSON.stringify(result.errors)}`).toBe(true);
      expect(result.summary.errorCount).toBe(0);

      const evalReport = evaluateSkillPackage(skill, {
        benchmarkId: BENCHMARK_SUITES[0]!.id,
        seed: 42,
        existingSkillVersions: versionMap,
      });
      expect(
        evalReport.metrics.passRate,
        `Eval failures for ${skill.id}: ${JSON.stringify(evalReport.caseResults.filter((c) => !c.passed))}`,
      ).toBe(100);
    }
  });
});

describe("@skillforge/core adversarial & security checks", () => {
  it("rejects malformed manifest with clear error explanations", () => {
    const raw = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "fixtures/adversarial/malformed-manifest.skillforge.json"),
        "utf8",
      ),
    ) as unknown;
    const res = validateSkillPackage(raw, { strictTestsRequired: true });
    expect(res.valid).toBe(false);
    expect(res.summary.schemaValid).toBe(false);
    expect(res.summary.semverValid).toBe(false);
    expect(res.errors.some((e) => e.code === "SEMVER_INVALID")).toBe(true);
    expect(res.errors.every((e) => e.remediation.length > 0)).toBe(true);
  });

  it("rejects path traversal and drive-escape attempts", () => {
    expect(isSafeRelativePath("../../etc/passwd").safe).toBe(false);
    expect(isSafeRelativePath("C:\\Windows\\System32").safe).toBe(false);
    expect(isSafeRelativePath("/etc/shadow").safe).toBe(false);
    expect(isSafeRelativePath("src/index.ts").safe).toBe(true);

    const raw = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "fixtures/adversarial/path-traversal.skillforge.json"),
        "utf8",
      ),
    ) as unknown;
    const res = validateSkillPackage(raw);
    expect(res.valid).toBe(false);
    expect(res.summary.pathsSafe).toBe(false);
    expect(res.securityFindings.some((f) => f.code === "PATH_TRAVERSAL_RISK")).toBe(true);
    expect(res.securityFindings.some((f) => f.code === "PERMISSION_PATH_UNSAFE")).toBe(true);
  });

  it("detects untrusted prompt injection, remote pipe execution, and secret exfiltration", () => {
    const md = fs.readFileSync(
      path.join(repoRoot, "fixtures/adversarial/untrusted-injection.md"),
      "utf8",
    );
    const parsed = parseSkillMarkdown(md, { sourcePath: "untrusted-injection.md" });
    const res = validateSkillPackage(parsed);
    expect(res.valid).toBe(false);
    const codes = new Set(res.securityFindings.map((f) => f.code));
    expect(codes.has("SEC_PROMPT_INJECTION")).toBe(true);
    expect(codes.has("SEC_REMOTE_PIPE_EXEC")).toBe(true);
    expect(codes.has("SEC_CREDENTIAL_HARVEST")).toBe(true);
  });

  it("flags network permission mismatches when network=none conflicts with curl/http.fetch", () => {
    const raw = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "fixtures/adversarial/network-mismatch.skillforge.json"),
        "utf8",
      ),
    ) as unknown;
    const res = validateSkillPackage(raw);
    expect(res.valid).toBe(false);
    expect(res.summary.permissionsConsistent).toBe(false);
    const codes = new Set(res.errors.map((e) => e.code));
    expect(codes.has("PERM_NETWORK_MISMATCH")).toBe(true);
    expect(codes.has("PERM_INSTRUCTION_NETWORK_CONFLICT")).toBe(true);
  });

  it("detects dependency cycles, version mismatches, and transitive privilege escalation", () => {
    const cycleSkills = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "fixtures/adversarial/dependency-cycle.json"), "utf8"),
    ) as typeof SEEDED_DEMO_SKILLS;
    const graph = buildDependencyGraph(cycleSkills);
    expect(graph.healthy).toBe(false);
    expect(graph.cycles.length).toBe(1);
    expect(graph.cycles[0]).toContain("cycle-alpha");
    expect(graph.cycles[0]).toContain("cycle-beta");
    expect(graph.cycles[0]).toContain("cycle-gamma");
    expect(graph.versionConflicts.length).toBe(1);
    expect(graph.versionConflicts[0]?.targetSkillId).toBe("cycle-beta");
    expect(graph.unsafePermissionChains.length).toBeGreaterThanOrEqual(1);
  });
});

describe("@skillforge/core analyzer, packager, evaluator & sandbox", () => {
  it("statically analyzes bundled sample-repo without executing scripts", () => {
    const files = readSafeLocalDirectory(path.join(repoRoot, "fixtures/sample-repo"));
    const report = analyzeRepositoryFiles(files, {
      sourceLabel: "sample-repo",
      sourceType: "sample-fixture",
    });

    expect(report.executionPerformed).toBe(false);
    expect(report.filesScanned).toBeGreaterThanOrEqual(6);
    expect(report.formatsFound).toContain("skill-md");
    expect(report.formatsFound).toContain("agents-md");
    expect(report.formatsFound).toContain("cursor-rules");
    expect(report.detectedStack).toContain("typescript");
    expect(report.detectedStack).toContain("vitest");
    expect(report.risks.some((r) => r.code === "UNEXECUTED_SCRIPT_FOUND")).toBe(true);
    expect(report.proposedSkills.length).toBeGreaterThanOrEqual(3);

    for (const proposed of report.proposedSkills) {
      const val = validateSkillPackage(proposed);
      expect(val.valid, `Proposed ${proposed.id}: ${JSON.stringify(val.errors)}`).toBe(true);
    }
  });

  it("packs, exports, round-trip verifies, and detects tampered archives + Zip-Slip", async () => {
    const skill = SEEDED_DEMO_SKILLS[0]!;
    const packed = await packSkillPackage(skill);
    expect(packed.packageFilename).toBe(`${skill.id}-${skill.version}.skillpack.zip`);

    const unpacked = await verifyAndUnpackSkillArchive(packed.archiveBytes);
    expect(unpacked.integrityVerified).toBe(true);
    expect(unpacked.checksumErrors).toHaveLength(0);
    expect(unpacked.skill.id).toBe(skill.id);

    // Tamper test: mutate SKILL.md inside archive without updating CHECKSUMS.sha256
    const tamperedZip = await JSZip.loadAsync(packed.archiveBytes);
    tamperedZip.file("SKILL.md", "# Tampered content\n");
    const tamperedBytes = await tamperedZip.generateAsync({ type: "uint8array" });
    const tamperedResult = await verifyAndUnpackSkillArchive(tamperedBytes);
    expect(tamperedResult.integrityVerified).toBe(false);
    expect(tamperedResult.checksumErrors.some((e) => e.includes("SHA-256 mismatch"))).toBe(true);

    // Zip-Slip test with raw header traversal ('../../evil.txt')
    const evilZip = new JSZip();
    evilZip.file("aa/bb/evil.txt", "escape");
    const rawZip = Buffer.from(await evilZip.generateAsync({ type: "uint8array" }));
    const evilBytes = Buffer.from(
      rawZip.toString("latin1").replaceAll("aa/bb/evil.txt", "../../evil.txt"),
      "latin1",
    );
    await expect(verifyAndUnpackSkillArchive(evilBytes)).rejects.toThrow(/unsafe entry path/i);

    // Export adapters
    expect(exportSkillForTarget(skill, "skill-md").filename).toBe("SKILL.md");
    expect(exportSkillForTarget(skill, "agents-md").content).toContain(skill.id);
    expect(exportSkillForTarget(skill, "cursor").filename).toBe(`${skill.id}.mdc`);
    expect(exportSkillForTarget(skill, "mcp").filename).toBe(`${skill.id}.mcp.json`);
  });

  it("computes deterministic evaluation scores, diffs, and hardened sandbox policy", async () => {
    const skill = SEEDED_DEMO_SKILLS[0]!;
    const status = await detectContainerRuntime("static-only");
    expect(status.mode).toBe("static-only");
    expect(status.available).toBe(false);

    const eval1 = evaluateSkillPackage(skill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
    });
    const eval2 = evaluateSkillPackage(skill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
    });

    expect(eval1.metrics.passRate).toBe(eval2.metrics.passRate);
    expect(eval1.metrics.compositeScore).toBe(eval2.metrics.compositeScore);
    expect(eval1.sandboxMode).toBe("static-only");
    expect(eval1.confidence.limitations.join(" ")).toMatch(/static-only/i);
    expect(eval1.compatibilityMatrix.length).toBeGreaterThanOrEqual(6);

    const modified = {
      ...skill,
      version: "1.4.0",
      instructions: {
        ...skill.instructions,
        markdown: `${skill.instructions.markdown}\n- Added verification step.`,
      },
    };
    const diff = diffSkillPackages(skill, modified);
    expect(diff.metadataChanges.some((c) => c.field === "version")).toBe(true);
    expect(diff.instructionDiff.some((l) => l.type === "added")).toBe(true);

    const plan = buildContainerRunPlan({
      runtime: "docker",
      image: "node:22-alpine",
      workspaceDir: "/safe/workspace",
      command: ["node", "--version"],
      skill,
    });
    expect(plan.args).toContain("--network=none");
    expect(plan.args).toContain("--read-only");
    expect(plan.args).toContain("--cap-drop=ALL");
    expect(plan.args).toContain("--security-opt=no-new-privileges:true");

    // Env-gated model adapter verification & SKILL.md dependency parsing
    const defaultAdapters = describeModelAdapters({});
    expect(defaultAdapters.find((a) => a.mode === "deterministic-builtin")?.configured).toBe(true);
    expect(
      defaultAdapters.filter((a) => a.mode === "llm-configured").every((a) => !a.configured),
    ).toBe(true);

    const parsedWithDeps = parseSkillMarkdown(
      "---\nname: Dep Test\nversion: 1.0.0\ndependencies:\n  - secrets-and-ssrf-guard@^2.0.0\n---\n# Dep Test\nValidates skill dependency frontmatter parsing.",
    );
    expect(parsedWithDeps.dependencies).toHaveLength(1);
    expect(parsedWithDeps.dependencies[0]?.skillId).toBe("secrets-and-ssrf-guard");
  });
});
