import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  BENCHMARK_SUITES,
  EVAL_CONFIG_VERSION,
  GeminiAdapter,
  MAX_ARCHIVE_ENTRIES,
  OpenAICompatibleAdapter,
  SEEDED_DEMO_SKILLS,
  SKILLFORGE_PACKAGE_JSON_SCHEMA,
  analyzeRepositoryFiles,
  buildContainerRunPlan,
  buildDependencyGraph,
  buildWorkspaceBundle,
  compareEvaluationRuns,
  createConfiguredModelAdapter,
  describeModelAdapters,
  diffSkillPackages,
  evaluateSkillPackage,
  evaluateSkillPackageAsync,
  evaluateSkillPolicy,
  exportSkillForTarget,
  generateSampleContractInput,
  generateSigningKeyPair,
  generateWorkspaceSbom,
  isSafeRelativePath,
  packSkillPackage,
  parseSkillMarkdown,
  resolveSkillLockfile,
  testSkillInputContract,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
  verifyWorkspaceBundle,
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

  it("signs archives with Ed25519 and rejects wrong keys or tampered checksums", async () => {
    const skill = SEEDED_DEMO_SKILLS[0]!;
    const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));
    const signerA = await generateSigningKeyPair();
    const signerB = await generateSigningKeyPair();

    expect(signerA.algorithm).toBe("Ed25519");
    expect(signerA.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(signerA.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(signerA.privateKeyPem).toContain("BEGIN PRIVATE KEY");

    const packed = await packSkillPackage(skill, {
      existingSkillVersions: versionMap,
      signingKey: {
        privateKeyPem: signerA.privateKeyPem,
        publicKeyPem: signerA.publicKeyPem,
      },
    });
    expect(packed.signature).toBeDefined();
    expect(packed.signature?.fingerprint).toBe(signerA.fingerprint);
    expect(packed.files["SIGNATURE.ed25519.json"]).toBeDefined();

    const verified = await verifyAndUnpackSkillArchive(packed.archiveBytes, {
      existingSkillVersions: versionMap,
      expectedPublicKeyPem: signerA.publicKeyPem,
    });
    expect(verified.integrityVerified).toBe(true);
    expect(verified.signaturePresent).toBe(true);
    expect(verified.signatureVerified).toBe(true);
    expect(verified.signerFingerprint).toBe(signerA.fingerprint);
    expect(verified.signatureErrors).toEqual([]);

    const wrongSigner = await verifyAndUnpackSkillArchive(packed.archiveBytes, {
      existingSkillVersions: versionMap,
      expectedPublicKeyPem: signerB.publicKeyPem,
    });
    expect(wrongSigner.integrityVerified).toBe(false);
    expect(wrongSigner.signatureVerified).toBe(false);
    expect(wrongSigner.signatureErrors.length).toBeGreaterThan(0);

    // Tamper CHECKSUMS.sha256 inside zip while keeping JSON intact
    const zip = await JSZip.loadAsync(packed.archiveBytes);
    const sigJson = JSON.parse(await zip.file("SIGNATURE.ed25519.json")!.async("string")) as {
      signatureBase64: string;
    };
    sigJson.signatureBase64 = Buffer.from("tampered-signature-bytes").toString("base64");
    zip.file("SIGNATURE.ed25519.json", JSON.stringify(sigJson, null, 2));
    const tamperedBytes = await zip.generateAsync({ type: "uint8array" });

    const tamperedResult = await verifyAndUnpackSkillArchive(tamperedBytes, {
      existingSkillVersions: versionMap,
    });
    expect(tamperedResult.signaturePresent).toBe(true);
    expect(tamperedResult.signatureVerified).toBe(false);
    expect(tamperedResult.integrityVerified).toBe(false);

    // Unsigned archive fails when caller requires trusted key
    const unsignedPacked = await packSkillPackage(skill, { existingSkillVersions: versionMap });
    const unsignedCheck = await verifyAndUnpackSkillArchive(unsignedPacked.archiveBytes, {
      existingSkillVersions: versionMap,
      expectedPublicKeyPem: signerA.publicKeyPem,
    });
    expect(unsignedCheck.signaturePresent).toBe(false);
    expect(unsignedCheck.integrityVerified).toBe(false);
    expect(unsignedCheck.signatureErrors.join(" ")).toMatch(/missing/i);
  });

  it("supports env-gated OpenAI-compatible and Gemini adapters with async evaluation", async () => {
    expect(() => createConfiguredModelAdapter({}, "llm")).toThrow(/not configured/i);

    const skill = SEEDED_DEMO_SKILLS[0]!;
    const expectedKeys = Array.from(new Set(skill.tests.flatMap((t) => t.expectedJsonKeys ?? [])));
    const expectedTokens = Array.from(
      new Set(skill.tests.flatMap((t) => t.expectedContains ?? [])),
    );
    const responseBodyObj: Record<string, string> = Object.fromEntries(
      expectedKeys.map((k) => [k, "ok"]),
    );
    responseBodyObj.signals = expectedTokens.join(" ");

    const openaiFetch: typeof fetch = async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain("/chat/completions");
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(responseBodyObj) } }],
        }),
        { status: 200 },
      );
    };

    const asyncSkill = {
      ...skill,
      tests: skill.tests.map((t) => ({ ...t, maxLatencyMs: 2500 })),
    };

    const openaiAdapter = new OpenAICompatibleAdapter({
      apiKey: "test-openai-key",
      model: "gpt-4o-mini",
      fetchImpl: openaiFetch,
    });
    const status = await detectContainerRuntime("static-only");
    const openaiReport = await evaluateSkillPackageAsync(asyncSkill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
      adapter: openaiAdapter,
    });
    expect(openaiReport.evalConfigVersion).toBe(EVAL_CONFIG_VERSION);
    expect(openaiReport.adapterId).toBe("openai-compatible-adapter");
    expect(openaiReport.metrics.passRate).toBe(100);

    const geminiFetch: typeof fetch = async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain(":generateContent");
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(responseBodyObj) }] } }],
        }),
        { status: 200 },
      );
    };

    const geminiAdapter = createConfiguredModelAdapter(
      {
        SKILLFORGE_LLM_PROVIDER: "gemini",
        SKILLFORGE_LLM_API_KEY: "test-gemini-key",
        SKILLFORGE_LLM_MODEL: "gemini-2.5-flash",
      },
      "llm",
      geminiFetch,
    );
    expect(geminiAdapter).toBeInstanceOf(GeminiAdapter);
    const geminiReport = await evaluateSkillPackageAsync(asyncSkill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 7,
      sandboxStatus: status,
      adapter: geminiAdapter,
    });
    expect(geminiReport.adapterId).toBe("gemini-adapter");
    expect(geminiReport.metrics.passRate).toBe(100);
  });

  it("resolves transitive lockfiles, detects cycles, and tests input contracts", async () => {
    const base = SEEDED_DEMO_SKILLS[0]!;
    const depLeaf = {
      ...base,
      id: "leaf-dep-skill",
      name: "Leaf Dep Skill",
      version: "1.2.0",
      dependencies: [],
      permissions: { ...base.permissions, riskClass: "high" as const },
      requiredTools: [{ name: "git-diff", purpose: "Inspect diff", required: true }],
    };
    const midSkill = {
      ...base,
      id: "mid-dep-skill",
      name: "Mid Dep Skill",
      version: "1.1.0",
      dependencies: [{ skillId: "leaf-dep-skill", versionRange: "^1.0.0", optional: false }],
      permissions: { ...base.permissions, riskClass: "medium" as const },
    };
    const rootSkill = {
      ...base,
      id: "root-app-skill",
      name: "Root App Skill",
      version: "2.0.0",
      dependencies: [{ skillId: "mid-dep-skill", versionRange: "^1.0.0", optional: false }],
      permissions: { ...base.permissions, riskClass: "low" as const },
    };

    const lock = await resolveSkillLockfile("root-app-skill", [rootSkill, midSkill, depLeaf]);
    expect(lock.healthy).toBe(true);
    expect(lock.lockfileVersion).toBe("1.0.0");
    expect(lock.resolvedSkills.map((s) => s.skillId)).toEqual([
      "leaf-dep-skill",
      "mid-dep-skill",
      "root-app-skill",
    ]);
    expect(lock.maxEffectiveRisk).toBe("high");
    expect(lock.toolRequirements).toContain("git-diff");

    // Cyclic closure flags unhealthy issue
    const cyclicLeaf = {
      ...depLeaf,
      dependencies: [{ skillId: "root-app-skill", versionRange: "^2.0.0", optional: false }],
    };
    const cyclicLock = await resolveSkillLockfile("root-app-skill", [
      rootSkill,
      midSkill,
      cyclicLeaf,
    ]);
    expect(cyclicLock.healthy).toBe(false);
    expect(cyclicLock.issues.join(" ")).toMatch(/cycle/i);

    // Contract playground helpers
    const sampleInput = generateSampleContractInput(base.contracts.inputSchema);
    const validRes = testSkillInputContract(base, sampleInput);
    expect(validRes.valid).toBe(true);
    expect(validRes.errors).toEqual([]);

    const badRes = testSkillInputContract(base, "invalid-non-object");
    expect(badRes.valid).toBe(false);
    expect(badRes.errors.length).toBeGreaterThan(0);
  });

  it("blocks signature metadata substitution and excessive archive entry bombs", async () => {
    const skill = SEEDED_DEMO_SKILLS[0]!;
    const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));
    const signer = await generateSigningKeyPair();
    const packed = await packSkillPackage(skill, {
      existingSkillVersions: versionMap,
      signingKey: { privateKeyPem: signer.privateKeyPem, publicKeyPem: signer.publicKeyPem },
    });

    // Reject signature claiming to cover an unexpected file instead of CHECKSUMS.sha256
    const zip = await JSZip.loadAsync(packed.archiveBytes);
    const sigObj = JSON.parse(await zip.file("SIGNATURE.ed25519.json")!.async("string")) as {
      signedFile: string;
    };
    sigObj.signedFile = "SKILL.md";
    zip.file("SIGNATURE.ed25519.json", JSON.stringify(sigObj, null, 2));
    const spoofedArchive = await zip.generateAsync({ type: "uint8array" });

    const spoofRes = await verifyAndUnpackSkillArchive(spoofedArchive, {
      existingSkillVersions: versionMap,
    });
    expect(spoofRes.signatureVerified).toBe(false);
    expect(spoofRes.integrityVerified).toBe(false);
    expect(spoofRes.signatureErrors.join(" ")).toMatch(/CHECKSUMS\.sha256/i);

    // Reject archive exceeding MAX_ARCHIVE_ENTRIES bomb ceiling
    const bombZip = new JSZip();
    for (let i = 0; i <= MAX_ARCHIVE_ENTRIES; i++) {
      bombZip.file(`file-${i}.txt`, "x");
    }
    const bombBytes = await bombZip.generateAsync({ type: "uint8array" });
    await expect(verifyAndUnpackSkillArchive(bombBytes)).rejects.toThrow(/exceeding maximum/i);
  });

  it("enforces governance policy profiles, tracks token/USD usage, diffs evaluation regressions, and signs in-toto release bundles", async () => {
    const base = SEEDED_DEMO_SKILLS[0]!;
    const versionMap = Object.fromEntries(SEEDED_DEMO_SKILLS.map((s) => [s.id, s.version]));
    const status = await detectContainerRuntime("static-only");

    // Deterministic eval reports explicit zero local token cost
    const detEval = evaluateSkillPackage(base, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
      existingSkillVersions: versionMap,
    });
    expect(detEval.usage?.costMethod).toBe("zero-local");
    expect(detEval.usage?.totalTokens).toBe(0);
    expect(detEval.usage?.estimatedCostUsd).toBe(0);

    // Live adapters parse real usage tokens & estimate USD cost
    const expectedKeys = Array.from(new Set(base.tests.flatMap((t) => t.expectedJsonKeys ?? [])));
    const expectedTokens = Array.from(new Set(base.tests.flatMap((t) => t.expectedContains ?? [])));
    const bodyObj: Record<string, string> = Object.fromEntries(expectedKeys.map((k) => [k, "ok"]));
    bodyObj.signals = expectedTokens.join(" ");

    const openaiEval = await evaluateSkillPackageAsync(base, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
      existingSkillVersions: versionMap,
      adapter: new OpenAICompatibleAdapter({
        apiKey: "test-key",
        model: "gpt-4o-mini",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify(bodyObj) } }],
              usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 },
            }),
            { status: 200 },
          ),
      }),
    });
    expect(openaiEval.usage?.costMethod).toBe("api-reported");
    expect(openaiEval.usage?.totalTokens).toBe(250 * base.tests.length);
    expect(openaiEval.usage?.estimatedCostUsd).toBeGreaterThan(0);

    // Regression diffing detects regressions when safety/case drops
    const degradedSkill = {
      ...base,
      permissions: { ...base.permissions, network: "unrestricted" as const },
    };
    const degradedEval = evaluateSkillPackage(degradedSkill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
      existingSkillVersions: versionMap,
    });
    const regression = compareEvaluationRuns(detEval, degradedEval);
    expect(regression.regressionDetected).toBe(true);
    expect(regression.safetyDelta).toBeLessThan(0);
    expect(regression.regressedDimensions).toContain("safety");

    // Governance Policy Gate: medium-risk container-hardening-audit passes strict-enterprise when signed
    const medSkill = SEEDED_DEMO_SKILLS.find((s) => s.id === "container-hardening-audit")!;
    const medEval = evaluateSkillPackage(medSkill, {
      benchmarkId: BENCHMARK_SUITES[0]!.id,
      seed: 42,
      sandboxStatus: status,
      existingSkillVersions: versionMap,
    });
    const strictSignedOk = evaluateSkillPolicy(medSkill, "strict-enterprise", {
      latestEvaluation: medEval,
      archiveSigned: true,
      existingSkillVersions: versionMap,
    });
    expect(strictSignedOk.passed).toBe(true);

    const strictUnsignedFail = evaluateSkillPolicy(medSkill, "strict-enterprise", {
      latestEvaluation: medEval,
      archiveSigned: false,
      existingSkillVersions: versionMap,
    });
    expect(strictUnsignedFail.passed).toBe(false);
    expect(strictUnsignedFail.findings.some((f) => f.ruleId === "release-signature")).toBe(true);

    // High-risk skill (pr-review-gatekeeper) passes standard-team but fails strict-enterprise
    const standardHighOk = evaluateSkillPolicy(base, "standard-team", {
      latestEvaluation: detEval,
      existingSkillVersions: versionMap,
    });
    expect(standardHighOk.passed).toBe(true);

    const netFail = evaluateSkillPolicy(degradedSkill, "strict-enterprise", {
      latestEvaluation: degradedEval,
      archiveSigned: true,
    });
    expect(netFail.passed).toBe(false);
    expect(netFail.findings.some((f) => f.ruleId === "network-egress")).toBe(true);

    // Transitive Workspace Release Bundle + in-toto Provenance + SBOM
    const signerA = await generateSigningKeyPair();
    const signerB = await generateSigningKeyPair();
    const bundle = await buildWorkspaceBundle(base.id, SEEDED_DEMO_SKILLS, {
      workspaceId: "prod",
      signingKey: { privateKeyPem: signerA.privateKeyPem, publicKeyPem: signerA.publicKeyPem },
    });
    expect(bundle.provenance._type).toBe("https://in-toto.io/Statement/v1");
    expect(bundle.provenance.predicate.workspaceId).toBe("prod");

    const verifiedBundle = await verifyWorkspaceBundle(bundle, {
      expectedPublicKeyPem: signerA.publicKeyPem,
    });
    expect(verifiedBundle.valid).toBe(true);
    expect(verifiedBundle.digestMatches).toBe(true);
    expect(verifiedBundle.signatureVerified).toBe(true);

    const wrongKeyBundle = await verifyWorkspaceBundle(bundle, {
      expectedPublicKeyPem: signerB.publicKeyPem,
    });
    expect(wrongKeyBundle.valid).toBe(false);
    expect(wrongKeyBundle.signatureVerified).toBe(false);

    // Tampered in-toto provenance predicate / subject must fail even if digests match
    const tamperedPredBundle = structuredClone(bundle);
    tamperedPredBundle.provenance.predicate.maxEffectiveRisk = "low";
    tamperedPredBundle.provenance.predicate.workspaceId = "tampered-ws";
    const tamperedPredRes = await verifyWorkspaceBundle(tamperedPredBundle, {
      expectedPublicKeyPem: signerA.publicKeyPem,
    });
    expect(tamperedPredRes.valid).toBe(false);
    expect(tamperedPredRes.errors.some((e) => e.includes("Provenance predicate"))).toBe(true);

    const tamperedSubjBundle = structuredClone(bundle);
    tamperedSubjBundle.provenance.subject[0]!.digest.sha256 = "0".repeat(64);
    const tamperedSubjRes = await verifyWorkspaceBundle(tamperedSubjBundle, {
      expectedPublicKeyPem: signerA.publicKeyPem,
    });
    expect(tamperedSubjRes.valid).toBe(false);
    expect(tamperedSubjRes.errors.some((e) => e.includes("Provenance subject SHA-256"))).toBe(true);

    const sbom = generateWorkspaceSbom(SEEDED_DEMO_SKILLS, "prod");
    expect(sbom.totalSkills).toBe(SEEDED_DEMO_SKILLS.length);
    expect(sbom.healthyDag).toBe(true);
    expect(sbom.externalTools.length).toBeGreaterThan(0);
  });
});
