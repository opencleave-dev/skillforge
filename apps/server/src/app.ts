import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import JSZip from "jszip";
import { z } from "zod";
import {
  BENCHMARK_SUITES,
  EVAL_CONFIG_VERSION,
  MAX_ARCHIVE_ENTRIES,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  POLICY_PROFILES,
  SKILLFORGE_PACKAGE_JSON_SCHEMA,
  analyzeRepositoryFiles,
  buildDependencyGraph,
  buildWorkspaceBundle,
  compareEvaluationRuns,
  describeModelAdapters,
  diffSkillPackages,
  evaluateSkillPolicy,
  exportSkillForTarget,
  generateSigningKeyPair,
  generateWorkspaceSbom,
  isSafeRelativePath,
  packSkillPackage,
  parseAgentsOrClaudeMarkdown,
  parseCursorRules,
  parseSkillForgeManifest,
  parseSkillMarkdown,
  resolveSkillLockfile,
  testSkillInputContract,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
  verifyWorkspaceBundle,
  type ExportTarget,
  type PolicyProfileId,
  type SkillCategory,
  type SkillPackage,
  type VirtualRepoFile,
  type WorkspaceReleaseBundle,
} from "@skillforge/core";
import { readSafeLocalDirectory } from "@skillforge/core/node";
import {
  normalizeWorkspaceId,
  wrapSyncStoreAsAsync,
  type AsyncSkillStore,
  type SkillListFilter,
  type SkillStore,
} from "@skillforge/db";
import { EvaluationWorkerClient } from "@skillforge/worker";
import { fetchPublicGitHubRepoFiles } from "./github.js";

export interface CreateAppOptions {
  store: SkillStore | AsyncSkillStore;
  workerClient?: EvaluationWorkerClient;
  allowedImportRoot?: string;
  sampleRepoDir?: string;
  webDistDir?: string;
  fetchImpl?: typeof fetch;
}

const UpsertSkillSchema = z.object({
  manifest: z.record(z.string(), z.unknown()),
  changelog: z.string().max(400).optional(),
});

const ValidatePayloadSchema = z.object({
  manifest: z.unknown().optional(),
  format: z
    .enum(["skillforge-json", "skill-md", "agents-md", "claude-md", "cursor-rules"])
    .optional(),
  content: z.string().max(100000).optional(),
  strictTestsRequired: z.boolean().optional(),
});

const EvaluateRequestSchema = z.object({
  benchmarkId: z.string().max(80).optional(),
  seed: z.number().int().min(1).max(1000000).optional(),
  adapterMode: z.enum(["deterministic", "llm"]).optional(),
});

const GitHubImportSchema = z.object({
  url: z.string().min(3).max(400),
});

const LocalImportSchema = z.object({
  directoryPath: z.string().min(1).max(400),
});

const ArchiveImportSchema = z.object({
  filename: z.string().min(1).max(200),
  contentBase64: z
    .string()
    .min(1)
    .max(8 * 1024 * 1024)
    .optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(260),
        content: z.string().max(256 * 1024),
      }),
    )
    .max(100)
    .optional(),
  expectedPublicKeyPem: z.string().max(4096).optional(),
});

const PackRequestSchema = z.object({
  privateKeyPem: z.string().max(4096).optional(),
  publicKeyPem: z.string().max(4096).optional(),
});

const VerifyPackageSchema = z.object({
  archiveBase64: z
    .string()
    .min(1)
    .max(8 * 1024 * 1024)
    .optional(),
  skillpackJson: z
    .string()
    .min(1)
    .max(1024 * 1024)
    .optional(),
  expectedPublicKeyPem: z.string().max(4096).optional(),
});

const ContractTestSchema = z.object({
  input: z.unknown(),
});

const CreateWorkspaceSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
});

const PolicyCheckSchema = z.object({
  profileId: z.enum(["strict-enterprise", "standard-team", "permissive-oss"]).optional(),
  archiveSigned: z.boolean().optional(),
});

const CompareEvaluationsSchema = z.object({
  baselineId: z.string().min(1).max(120),
  currentId: z.string().min(1).max(120),
});

const VerifyBundleSchema = z.object({
  bundle: z.record(z.string(), z.unknown()),
  expectedPublicKeyPem: z.string().max(4096).optional(),
});

function resolveRequestWorkspace(c: {
  req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined };
}): { scope?: string; write: string } {
  const raw = c.req.query("workspace") ?? c.req.header("x-skillforge-workspace");
  if (!raw || !raw.trim()) {
    return { scope: undefined, write: "default" };
  }
  const clean = normalizeWorkspaceId(raw);
  return { scope: clean, write: clean };
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function resolveContainmentPath(rootDir: string, candidatePath: string): string {
  const realRoot = fs.realpathSync(rootDir);
  const resolved = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(realRoot, candidatePath);
  const realTarget = fs.realpathSync(resolved);
  const rel = path.relative(realRoot, realTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Access denied: local import path '${candidatePath}' is outside allowed root '${realRoot}'.`,
    );
  }
  return realTarget;
}

function asAsyncStore(store: SkillStore | AsyncSkillStore): AsyncSkillStore {
  return "init" in store ? store : wrapSyncStoreAsAsync(store);
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const store = asAsyncStore(options.store);
  const worker = options.workerClient ?? new EvaluationWorkerClient();
  const allowedRoot = path.resolve(options.allowedImportRoot ?? process.cwd());
  const sampleRepoDir =
    options.sampleRepoDir ?? path.resolve(process.cwd(), "fixtures/sample-repo");

  app.use(
    "*",
    secureHeaders({
      xFrameOptions: "DENY",
      xContentTypeOptions: "nosniff",
      referrerPolicy: "no-referrer",
    }),
  );

  app.onError((err, c) => {
    if (err.message.includes("Invalid workspace ID")) {
      return c.json({ error: err.message }, 400);
    }
    return c.json({ error: err.message || "Internal server error." }, 500);
  });

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 10 * 1024 * 1024,
      onError: (c) => c.json({ error: "Payload exceeds 10 MB request limit." }, 413),
    }),
  );

  // Health & runtime posture
  app.get("/api/health", async (c) => {
    const sandbox = await worker.getSandboxStatus();
    return c.json({
      ok: true,
      service: "skillforge",
      version: "0.3.0",
      storeDriver: store.driver,
      sandbox,
      modelAdapters: describeModelAdapters(process.env),
      workspaces: await store.listWorkspaces(),
    });
  });

  // Workspaces & Workspace SBOM
  app.get("/api/workspaces", async (c) => {
    return c.json({ workspaces: await store.listWorkspaces() });
  });

  app.post("/api/workspaces", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CreateWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid workspace payload.", details: parsed.error.issues }, 400);
    }
    try {
      const workspace = await store.createWorkspace(
        parsed.data.id,
        parsed.data.name,
        parsed.data.description ?? "",
      );
      return c.json({ workspace }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Could not create workspace." },
        400,
      );
    }
  });

  app.get("/api/workspaces/sbom", async (c) => {
    const ws = resolveRequestWorkspace(c);
    const workspaceId = ws.scope ?? "default";
    const [catalog, graph] = await Promise.all([
      store.listSkills({ workspaceId }),
      store.getDependencyGraph(workspaceId),
    ]);
    return c.json({
      sbom: generateWorkspaceSbom(
        catalog.map((r) => r.skill),
        workspaceId,
        graph,
      ),
    });
  });

  app.get("/api/policies", (c) => {
    return c.json({ profiles: POLICY_PROFILES });
  });

  app.get("/api/schema", (c) => {
    return c.json(SKILLFORGE_PACKAGE_JSON_SCHEMA);
  });

  app.get("/api/fixtures/adversarial", (c) => {
    const adversarialDir = path.resolve(sampleRepoDir, "../adversarial");
    const rawProbes: Array<{
      id: string;
      label: string;
      format: "skillforge-json" | "skill-md";
      content: string;
    }> = [
      {
        id: "malformed-manifest",
        label: "Malformed Manifest (Bad ID, SemVer & Category)",
        format: "skillforge-json",
        content: fs.existsSync(path.join(adversarialDir, "malformed-manifest.skillforge.json"))
          ? fs.readFileSync(path.join(adversarialDir, "malformed-manifest.skillforge.json"), "utf8")
          : '{"schemaVersion":"1.0.0","id":"Bad_ID","version":"invalid"}',
      },
      {
        id: "path-traversal",
        label: "Path Traversal & Windows Drive Escape",
        format: "skillforge-json",
        content: fs.existsSync(path.join(adversarialDir, "path-traversal.skillforge.json"))
          ? fs.readFileSync(path.join(adversarialDir, "path-traversal.skillforge.json"), "utf8")
          : "",
      },
      {
        id: "untrusted-injection",
        label: "Prompt Injection + Remote Pipe + Secret Harvest",
        format: "skill-md",
        content: fs.existsSync(path.join(adversarialDir, "untrusted-injection.md"))
          ? fs.readFileSync(path.join(adversarialDir, "untrusted-injection.md"), "utf8")
          : "",
      },
      {
        id: "network-mismatch",
        label: "Hidden Network Tool Conflict (network=none vs curl)",
        format: "skillforge-json",
        content: fs.existsSync(path.join(adversarialDir, "network-mismatch.skillforge.json"))
          ? fs.readFileSync(path.join(adversarialDir, "network-mismatch.skillforge.json"), "utf8")
          : "",
      },
    ];
    return c.json({ probes: rawProbes.filter((p) => p.content.length > 0) });
  });

  app.get("/api/benchmarks", async (c) => {
    return c.json({
      suites: await store.listBenchmarkSuites(),
      builtinSuites: BENCHMARK_SUITES,
      evalConfigVersion: EVAL_CONFIG_VERSION,
      adapters: describeModelAdapters(process.env),
    });
  });

  // Marketplace & Skill CRUD
  app.get("/api/skills", async (c) => {
    let ws: { scope?: string; write: string };
    try {
      ws = resolveRequestWorkspace(c);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Invalid workspace." }, 400);
    }
    const filter: SkillListFilter = {
      search: c.req.query("search") ?? undefined,
      category: (c.req.query("category") as SkillCategory | "all" | undefined) ?? "all",
      risk: (c.req.query("risk") as SkillListFilter["risk"]) ?? "all",
      runtime: c.req.query("runtime") ?? "all",
      sort: (c.req.query("sort") as SkillListFilter["sort"]) ?? "composite",
      workspaceId: ws.scope,
    };
    const skills = await store.listSkills(filter);
    return c.json({ skills, total: skills.length });
  });

  app.get("/api/skills/:id", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const record = await store.getSkill(id, ws.scope);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    return c.json({
      record,
      versions: await store.listVersions(id),
      evaluations: await store.listEvaluations(id, ws.scope),
    });
  });

  app.post("/api/skills", async (c) => {
    const ws = resolveRequestWorkspace(c);
    const body = await c.req.json().catch(() => null);
    const parsed = UpsertSkillSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request payload.", details: parsed.error.issues }, 400);
    }

    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );
    const validation = validateSkillPackage(parsed.data.manifest, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    if (!validation.valid) {
      return c.json({ error: "Skill manifest failed validation checks.", validation }, 400);
    }

    const pkg = parsed.data.manifest as unknown as SkillPackage;
    try {
      const record = await store.upsertSkill(pkg, {
        changelog: parsed.data.changelog ?? `Saved version ${pkg.version}`,
        workspaceId: ws.write,
      });
      return c.json({ record, validation }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to save skill in workspace." },
        409,
      );
    }
  });

  app.put("/api/skills/:id", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const body = await c.req.json().catch(() => null);
    const parsed = UpsertSkillSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request payload.", details: parsed.error.issues }, 400);
    }

    const pkg = parsed.data.manifest as unknown as SkillPackage;
    if (pkg.id !== id) {
      return c.json({ error: `Manifest id '${pkg.id}' does not match route id '${id}'.` }, 400);
    }

    const previous = await store.getSkill(id, ws.scope);
    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );
    const validation = validateSkillPackage(pkg, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    if (!validation.valid) {
      return c.json({ error: "Skill manifest failed validation checks.", validation }, 400);
    }

    try {
      const record = await store.upsertSkill(pkg, {
        changelog: parsed.data.changelog ?? `Updated to ${pkg.version}`,
        workspaceId: ws.write,
      });
      const diff = previous ? diffSkillPackages(previous.skill, pkg) : null;
      return c.json({ record, validation, diff });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to update skill in workspace." },
        409,
      );
    }
  });

  app.delete("/api/skills/:id", async (c) => {
    const id = c.req.param("id");
    const deleted = await store.deleteSkill(id);
    if (!deleted) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    return c.json({ deleted: true, id });
  });

  app.get("/api/skills/:id/versions", async (c) => {
    const id = c.req.param("id");
    return c.json({ versions: await store.listVersions(id) });
  });

  app.get("/api/skills/:id/diff", async (c) => {
    const id = c.req.param("id");
    const fromVersion = c.req.query("from");
    const toVersion = c.req.query("to");
    if (!fromVersion || !toVersion) {
      return c.json({ error: "Both 'from' and 'to' query parameters are required." }, 400);
    }
    const fromRec = await store.getVersion(id, fromVersion);
    const toRec = await store.getVersion(id, toVersion);
    if (!fromRec || !toRec) {
      return c.json({ error: "Requested skill version(s) not found." }, 404);
    }
    return c.json({ diff: diffSkillPackages(fromRec.manifest, toRec.manifest) });
  });

  // Live Contract Playground validation
  app.post("/api/skills/:id/contract-test", async (c) => {
    const id = c.req.param("id");
    const record = await store.getSkill(id);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = ContractTestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Expected JSON body { input: ... }." }, 400);
    }
    return c.json({ result: testSkillInputContract(record.skill, parsed.data.input) });
  });

  // Transitive dependency lockfile & Policy Gate endpoints
  app.get("/api/skills/:id/lock", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const allSkills = (await store.listSkills({ workspaceId: ws.scope })).map((r) => r.skill);
    if (!allSkills.some((s) => s.id === id)) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const lockfile = await resolveSkillLockfile(id, allSkills);
    return c.json({ lockfile });
  });

  app.post("/api/skills/:id/policy-check", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const record = await store.getSkill(id, ws.scope);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = PolicyCheckSchema.safeParse(rawBody);
    const profileId: PolicyProfileId =
      parsed.success && parsed.data.profileId ? parsed.data.profileId : "standard-team";
    const [graph, catalog] = await Promise.all([
      store.getDependencyGraph(ws.scope),
      store.listSkills({ workspaceId: ws.scope }),
    ]);
    const versionMap = Object.fromEntries(catalog.map((r) => [r.skill.id, r.skill.version]));
    const policyResult = evaluateSkillPolicy(record.skill, profileId, {
      latestEvaluation: record.latestEvaluation,
      dependencyGraph: graph,
      archiveSigned: parsed.success ? parsed.data.archiveSigned : undefined,
      existingSkillVersions: versionMap,
    });
    return c.json({ policyResult });
  });

  // Validation Lab endpoint
  app.post("/api/validate", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ValidatePayloadSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid validation payload.", details: parsed.error.issues }, 400);
    }

    let manifestToValidate: unknown = parsed.data.manifest;
    let parsedManifest: SkillPackage | undefined;

    if (!manifestToValidate && parsed.data.content) {
      const fmt = parsed.data.format ?? "skillforge-json";
      if (fmt === "skillforge-json") {
        const res = parseSkillForgeManifest(parsed.data.content);
        if (!res.ok) {
          return c.json({
            validation: {
              valid: false,
              errors: [
                {
                  code: "JSON_PARSE_ERROR",
                  severity: "error",
                  path: "$",
                  message: res.error,
                  remediation: "Provide valid JSON syntax.",
                },
              ],
              warnings: [],
              securityFindings: [],
              summary: {
                errorCount: 1,
                warningCount: 0,
                securityFindingCount: 0,
                schemaValid: false,
                semverValid: false,
                pathsSafe: true,
                permissionsConsistent: false,
              },
            },
          });
        }
        manifestToValidate = res.manifest;
        parsedManifest = res.manifest;
      } else if (fmt === "skill-md") {
        parsedManifest = parseSkillMarkdown(parsed.data.content);
        manifestToValidate = parsedManifest;
      } else if (fmt === "agents-md" || fmt === "claude-md") {
        parsedManifest = parseAgentsOrClaudeMarkdown(parsed.data.content, fmt);
        manifestToValidate = parsedManifest;
      } else {
        parsedManifest = parseCursorRules(parsed.data.content);
        manifestToValidate = parsedManifest;
      }
    }

    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );
    const validation = validateSkillPackage(manifestToValidate, {
      existingSkillVersions: versionMap,
      strictTestsRequired: parsed.data.strictTestsRequired ?? false,
    });

    return c.json({ validation, parsedManifest });
  });

  // Worker-isolated evaluation
  app.post("/api/skills/:id/evaluate", async (c) => {
    const id = c.req.param("id");
    const record = await store.getSkill(id);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = EvaluateRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid evaluation options.", details: parsed.error.issues }, 400);
    }

    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );

    try {
      const ws = resolveRequestWorkspace(c);
      const { report, sandboxStatus, workerPid } = await worker.runEvaluation({
        skill: record.skill,
        benchmarkId: parsed.data.benchmarkId,
        seed: parsed.data.seed,
        existingSkillVersions: versionMap,
        adapterMode: parsed.data.adapterMode,
      });

      await store.saveEvaluationRun(report, ws.write);
      return c.json({ report, sandboxStatus, workerPid });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Evaluation execution failed." },
        400,
      );
    }
  });

  app.get("/api/evaluations", async (c) => {
    const ws = resolveRequestWorkspace(c);
    const skillId = c.req.query("skillId") ?? undefined;
    return c.json({ evaluations: await store.listEvaluations(skillId, ws.scope) });
  });

  app.get("/api/evaluations/trends", async (c) => {
    const ws = resolveRequestWorkspace(c);
    const skillId = c.req.query("skillId") ?? undefined;
    return c.json({ trends: await store.getEvaluationTrends(skillId, ws.scope) });
  });

  app.post("/api/evaluations/compare", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = CompareEvaluationsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Expected { baselineId, currentId }." }, 400);
    }
    const [baseline, current] = await Promise.all([
      store.getEvaluationById(parsed.data.baselineId),
      store.getEvaluationById(parsed.data.currentId),
    ]);
    if (!baseline || !current) {
      return c.json({ error: "Baseline or current evaluation run was not found." }, 404);
    }
    return c.json({ comparison: compareEvaluationRuns(baseline, current) });
  });

  app.get("/api/skills/:id/regressions", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const evals = await store.listEvaluations(id, ws.scope);
    const baselineId = c.req.query("baselineId");
    const currentId = c.req.query("currentId");
    const current = currentId ? evals.find((e) => e.id === currentId) : evals[0];
    const baseline = baselineId ? evals.find((e) => e.id === baselineId) : evals[1];
    const comparison = baseline && current ? compareEvaluationRuns(baseline, current) : null;
    return c.json({ comparison, evaluations: evals });
  });

  // Dependency graph
  app.get("/api/graph", async (c) => {
    const ws = resolveRequestWorkspace(c);
    return c.json({ graph: await store.getDependencyGraph(ws.scope) });
  });

  app.post("/api/graph/preview", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || !Array.isArray((body as { skills?: unknown }).skills)) {
      return c.json({ error: "Expected { skills: SkillPackage[] }." }, 400);
    }
    const graph = buildDependencyGraph((body as { skills: SkillPackage[] }).skills);
    return c.json({ graph });
  });

  // Import & static analysis endpoints (zero script execution!)
  app.post("/api/import/sample", async (c) => {
    if (!fs.existsSync(sampleRepoDir)) {
      return c.json({ error: "Bundled sample repository fixture was not found on disk." }, 404);
    }
    const ws = resolveRequestWorkspace(c);
    const files = readSafeLocalDirectory(sampleRepoDir);
    const report = analyzeRepositoryFiles(files, {
      sourceLabel: "sample-repo (Acme Payments)",
      sourceType: "sample-fixture",
    });
    const importRecord = await store.saveImportRecord(report, ws.write);
    return c.json({ importRecord, report });
  });

  app.post("/api/import/local", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = LocalImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid local import request." }, 400);
    }

    let safeDir: string;
    try {
      safeDir = resolveContainmentPath(allowedRoot, parsed.data.directoryPath);
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : "Invalid or forbidden local import path.",
        },
        403,
      );
    }

    const files = readSafeLocalDirectory(safeDir);
    const ws = resolveRequestWorkspace(c);
    const report = analyzeRepositoryFiles(files, {
      sourceLabel: path.basename(safeDir) || "local-project",
      sourceType: "local",
    });
    const importRecord = await store.saveImportRecord(report, ws.write);
    return c.json({ importRecord, report });
  });

  app.post("/api/import/github", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = GitHubImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid GitHub URL payload." }, 400);
    }

    try {
      const ws = resolveRequestWorkspace(c);
      const fetched = await fetchPublicGitHubRepoFiles(parsed.data.url, {
        fetchImpl: options.fetchImpl,
      });
      const report = analyzeRepositoryFiles(fetched.files, {
        sourceLabel: `${fetched.ref.owner}/${fetched.ref.repo}`,
        sourceType: "github",
        repositoryUrl: fetched.ref.normalizedUrl,
      });
      const importRecord = await store.saveImportRecord(report, ws.write);
      return c.json({
        importRecord,
        report,
        defaultBranch: fetched.defaultBranch,
      });
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : "Failed to import public GitHub repository.",
        },
        400,
      );
    }
  });

  app.post("/api/import/archive", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ArchiveImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid archive import payload.", details: parsed.error.issues },
        400,
      );
    }

    if (parsed.data.files && parsed.data.files.length > 0) {
      const ws = resolveRequestWorkspace(c);
      const report = analyzeRepositoryFiles(
        parsed.data.files.map((f) => ({
          path: f.path,
          content: f.content,
          sizeBytes: Buffer.byteLength(f.content, "utf8"),
        })),
        {
          sourceLabel: parsed.data.filename,
          sourceType: "archive",
        },
      );
      const importRecord = await store.saveImportRecord(report, ws.write);
      return c.json({ kind: "repo-analysis", importRecord, report });
    }

    if (!parsed.data.contentBase64) {
      return c.json({ error: "Provide contentBase64 or files array." }, 400);
    }

    const bytes = Uint8Array.from(Buffer.from(parsed.data.contentBase64, "base64"));
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      return c.json({ error: "Invalid or corrupted ZIP archive payload." }, 400);
    }

    const entryList = Object.entries(zip.files);
    if (entryList.length > MAX_ARCHIVE_ENTRIES) {
      return c.json(
        {
          error: `Rejected ZIP archive: contains ${entryList.length} entries, exceeding maximum of ${MAX_ARCHIVE_ENTRIES}.`,
        },
        400,
      );
    }

    if (zip.files["skillforge.json"] && zip.files["CHECKSUMS.sha256"]) {
      const versionMap = Object.fromEntries(
        (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
      );
      try {
        const verifyResult = await verifyAndUnpackSkillArchive(bytes, {
          existingSkillVersions: versionMap,
          expectedPublicKeyPem: parsed.data.expectedPublicKeyPem,
        });
        return c.json({ kind: "skill-package", verifyResult });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Skill package unpack failed." },
          400,
        );
      }
    }

    const virtualFiles: VirtualRepoFile[] = [];
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let totalUncompressedBytes = 0;

    for (const [entryPath, zipEntry] of entryList) {
      const rawOriginalName = (zipEntry as unknown as { unsafeOriginalName?: string })
        .unsafeOriginalName;
      if (rawOriginalName) {
        const rawCheck = isSafeRelativePath(rawOriginalName.replace(/\\/g, "/"));
        if (!rawCheck.safe) {
          return c.json(
            { error: `Rejected unsafe archive path '${rawOriginalName}': ${rawCheck.reason}` },
            400,
          );
        }
      }
      if (zipEntry.dir) continue;
      const clean = entryPath.replace(/\\/g, "/");
      const safe = isSafeRelativePath(clean);
      if (!safe.safe) {
        return c.json(
          { error: `Rejected unsafe archive path '${entryPath}': ${safe.reason}` },
          400,
        );
      }
      const rawBytes = await zipEntry.async("uint8array");
      totalUncompressedBytes += rawBytes.byteLength;
      if (totalUncompressedBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
        return c.json(
          {
            error: `Rejected ZIP archive: uncompressed size exceeds ${MAX_ARCHIVE_UNCOMPRESSED_BYTES} byte limit.`,
          },
          400,
        );
      }
      const content = decoder.decode(rawBytes);
      virtualFiles.push({
        path: clean,
        content,
        sizeBytes: rawBytes.byteLength,
      });
    }

    const ws = resolveRequestWorkspace(c);
    const report = analyzeRepositoryFiles(virtualFiles, {
      sourceLabel: parsed.data.filename,
      sourceType: "archive",
    });
    const importRecord = await store.saveImportRecord(report, ws.write);
    return c.json({ kind: "repo-analysis", importRecord, report });
  });

  app.get("/api/imports", async (c) => {
    const ws = resolveRequestWorkspace(c);
    return c.json({ imports: await store.listImportRecords(25, ws.scope) });
  });

  // Ephemeral dev Ed25519 key generation (never stored on server)
  app.post("/api/keys/ephemeral", async (c) => {
    const keyPair = await generateSigningKeyPair();
    return c.json({ keyPair });
  });

  // Pack, sign, export & roundtrip verify
  app.post("/api/skills/:id/pack", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const record = await store.getSkill(id, ws.scope);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const bodyParsed = PackRequestSchema.safeParse(rawBody);
    const signingKey =
      bodyParsed.success && bodyParsed.data.privateKeyPem
        ? {
            privateKeyPem: bodyParsed.data.privateKeyPem,
            publicKeyPem: bodyParsed.data.publicKeyPem,
          }
        : undefined;

    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );
    try {
      const packed = await packSkillPackage(record.skill, {
        existingSkillVersions: versionMap,
        signingKey,
      });
      return c.json({
        packageFilename: packed.packageFilename,
        manifest: packed.manifest,
        checksums: packed.checksums,
        signature: packed.signature,
        files: Object.keys(packed.files).sort(),
        archiveBase64: packed.archiveBase64,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to pack skill." }, 400);
    }
  });

  app.post("/api/skills/:id/bundle", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const record = await store.getSkill(id, ws.scope);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const rawBody = await c.req.json().catch(() => ({}));
    const bodyParsed = PackRequestSchema.safeParse(rawBody);
    const signingKey =
      bodyParsed.success && bodyParsed.data.privateKeyPem
        ? {
            privateKeyPem: bodyParsed.data.privateKeyPem,
            publicKeyPem: bodyParsed.data.publicKeyPem,
          }
        : undefined;
    const catalogSkills = (await store.listSkills({ workspaceId: ws.scope })).map((r) => r.skill);
    try {
      const bundle = await buildWorkspaceBundle(id, catalogSkills, {
        workspaceId: ws.scope ?? ws.write,
        evalConfigVersion: EVAL_CONFIG_VERSION,
        signingKey,
      });
      return c.json({ bundle });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to build workspace release bundle." },
        400,
      );
    }
  });

  app.post("/api/bundles/verify", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = VerifyBundleSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Expected { bundle, expectedPublicKeyPem? }." }, 400);
    }
    try {
      const verifyResult = await verifyWorkspaceBundle(
        parsed.data.bundle as unknown as WorkspaceReleaseBundle,
        { expectedPublicKeyPem: parsed.data.expectedPublicKeyPem },
      );
      return c.json({ verifyResult });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Bundle verification failed." },
        400,
      );
    }
  });

  app.get("/api/skills/:id/export", async (c) => {
    const id = c.req.param("id");
    const ws = resolveRequestWorkspace(c);
    const record = await store.getSkill(id, ws.scope);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const target = (c.req.query("target") ?? "skillforge") as ExportTarget;
    if (!["skillforge", "skill-md", "agents-md", "cursor", "mcp"].includes(target)) {
      return c.json({ error: `Unsupported export target '${target}'.` }, 400);
    }
    return c.json(exportSkillForTarget(record.skill, target));
  });

  app.post("/api/packages/verify", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = VerifyPackageSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid verification payload." }, 400);
    }

    const versionMap = Object.fromEntries(
      (await store.listSkills()).map((r) => [r.skill.id, r.skill.version]),
    );

    if (parsed.data.archiveBase64) {
      try {
        const bytes = Uint8Array.from(Buffer.from(parsed.data.archiveBase64, "base64"));
        const verifyResult = await verifyAndUnpackSkillArchive(bytes, {
          existingSkillVersions: versionMap,
          expectedPublicKeyPem: parsed.data.expectedPublicKeyPem,
        });
        return c.json({ verifyResult });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Package verification failed." },
          400,
        );
      }
    }

    if (parsed.data.skillpackJson) {
      const parsedManifest = parseSkillForgeManifest(parsed.data.skillpackJson);
      if (!parsedManifest.ok) {
        return c.json({ error: parsedManifest.error }, 400);
      }
      const validation = validateSkillPackage(parsedManifest.manifest, {
        existingSkillVersions: versionMap,
      });
      return c.json({
        verifyResult: {
          skill: parsedManifest.manifest,
          integrityVerified: validation.valid,
          checksumErrors: [],
          signaturePresent: false,
          signatureVerified: false,
          signatureErrors: [],
          validation,
          filesFound: ["skillforge.json"],
        },
      });
    }

    return c.json({ error: "Provide archiveBase64 or skillpackJson." }, 400);
  });

  // Production static SPA hosting when webDistDir is available
  if (options.webDistDir && fs.existsSync(options.webDistDir)) {
    const distRoot = path.resolve(options.webDistDir);
    app.get("*", (c) => {
      if (c.req.path.startsWith("/api/")) {
        return c.json({ error: "API route not found." }, 404);
      }
      const rel = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
      const candidate = path.resolve(distRoot, rel);
      const relCheck = path.relative(distRoot, candidate);
      const targetFile =
        !relCheck.startsWith("..") &&
        !path.isAbsolute(relCheck) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
          ? candidate
          : path.join(distRoot, "index.html");

      const ext = path.extname(targetFile).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const contents = fs.readFileSync(targetFile);
      return c.body(contents, 200, { "Content-Type": mime });
    });
  }

  return app;
}
