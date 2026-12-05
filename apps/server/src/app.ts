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
  SKILLFORGE_PACKAGE_JSON_SCHEMA,
  analyzeRepositoryFiles,
  buildDependencyGraph,
  describeModelAdapters,
  diffSkillPackages,
  exportSkillForTarget,
  isSafeRelativePath,
  packSkillPackage,
  parseAgentsOrClaudeMarkdown,
  parseCursorRules,
  parseSkillForgeManifest,
  parseSkillMarkdown,
  validateSkillPackage,
  verifyAndUnpackSkillArchive,
  type ExportTarget,
  type SkillCategory,
  type SkillPackage,
  type VirtualRepoFile,
} from "@skillforge/core";
import { readSafeLocalDirectory } from "@skillforge/core/node";
import type { SkillListFilter, SkillStore } from "@skillforge/db";
import { EvaluationWorkerClient } from "@skillforge/worker";
import { fetchPublicGitHubRepoFiles } from "./github.js";

export interface CreateAppOptions {
  store: SkillStore;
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
});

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

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const store = options.store;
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
      version: "0.1.0",
      sandbox,
      modelAdapters: describeModelAdapters(process.env),
    });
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

  app.get("/api/benchmarks", (c) => {
    return c.json({
      suites: store.listBenchmarkSuites(),
      builtinSuites: BENCHMARK_SUITES,
      evalConfigVersion: EVAL_CONFIG_VERSION,
      adapters: describeModelAdapters(process.env),
    });
  });

  // Marketplace & Skill CRUD
  app.get("/api/skills", (c) => {
    const filter: SkillListFilter = {
      search: c.req.query("search") ?? undefined,
      category: (c.req.query("category") as SkillCategory | "all" | undefined) ?? "all",
      risk: (c.req.query("risk") as SkillListFilter["risk"]) ?? "all",
      runtime: c.req.query("runtime") ?? "all",
      sort: (c.req.query("sort") as SkillListFilter["sort"]) ?? "composite",
    };
    const skills = store.listSkills(filter);
    return c.json({ skills, total: skills.length });
  });

  app.get("/api/skills/:id", (c) => {
    const id = c.req.param("id");
    const record = store.getSkill(id);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    return c.json({
      record,
      versions: store.listVersions(id),
      evaluations: store.listEvaluations(id),
    });
  });

  app.post("/api/skills", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = UpsertSkillSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request payload.", details: parsed.error.issues }, 400);
    }

    const versionMap = Object.fromEntries(
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
    );
    const validation = validateSkillPackage(parsed.data.manifest, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    if (!validation.valid) {
      return c.json(
        {
          error: "Skill manifest failed validation checks.",
          validation,
        },
        400,
      );
    }

    const pkg = parsed.data.manifest as unknown as SkillPackage;
    const record = store.upsertSkill(pkg, {
      changelog: parsed.data.changelog ?? `Saved version ${pkg.version}`,
    });

    return c.json({ record, validation }, 201);
  });

  app.put("/api/skills/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = UpsertSkillSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request payload.", details: parsed.error.issues }, 400);
    }

    const pkg = parsed.data.manifest as unknown as SkillPackage;
    if (pkg.id !== id) {
      return c.json({ error: `Manifest id '${pkg.id}' does not match route id '${id}'.` }, 400);
    }

    const previous = store.getSkill(id);
    const versionMap = Object.fromEntries(
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
    );
    const validation = validateSkillPackage(pkg, {
      existingSkillVersions: versionMap,
      strictTestsRequired: false,
    });

    if (!validation.valid) {
      return c.json({ error: "Skill manifest failed validation checks.", validation }, 400);
    }

    const record = store.upsertSkill(pkg, {
      changelog: parsed.data.changelog ?? `Updated to ${pkg.version}`,
    });
    const diff = previous ? diffSkillPackages(previous.skill, pkg) : null;

    return c.json({ record, validation, diff });
  });

  app.delete("/api/skills/:id", (c) => {
    const id = c.req.param("id");
    const deleted = store.deleteSkill(id);
    if (!deleted) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    return c.json({ deleted: true, id });
  });

  app.get("/api/skills/:id/versions", (c) => {
    const id = c.req.param("id");
    const versions = store.listVersions(id);
    return c.json({ versions });
  });

  app.get("/api/skills/:id/diff", (c) => {
    const id = c.req.param("id");
    const fromVersion = c.req.query("from");
    const toVersion = c.req.query("to");
    if (!fromVersion || !toVersion) {
      return c.json({ error: "Both 'from' and 'to' query parameters are required." }, 400);
    }
    const fromRec = store.getVersion(id, fromVersion);
    const toRec = store.getVersion(id, toVersion);
    if (!fromRec || !toRec) {
      return c.json({ error: "Requested skill version(s) not found." }, 404);
    }
    return c.json({ diff: diffSkillPackages(fromRec.manifest, toRec.manifest) });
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
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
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
    const record = store.getSkill(id);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = EvaluateRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid evaluation options.", details: parsed.error.issues }, 400);
    }

    const versionMap = Object.fromEntries(
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
    );

    const { report, sandboxStatus, workerPid } = await worker.runEvaluation({
      skill: record.skill,
      benchmarkId: parsed.data.benchmarkId,
      seed: parsed.data.seed,
      existingSkillVersions: versionMap,
    });

    store.saveEvaluationRun(report);
    return c.json({ report, sandboxStatus, workerPid });
  });

  app.get("/api/evaluations", (c) => {
    const skillId = c.req.query("skillId") ?? undefined;
    return c.json({ evaluations: store.listEvaluations(skillId) });
  });

  // Dependency graph
  app.get("/api/graph", (c) => {
    return c.json({ graph: store.getDependencyGraph() });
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
  app.post("/api/import/sample", (c) => {
    if (!fs.existsSync(sampleRepoDir)) {
      return c.json({ error: "Bundled sample repository fixture was not found on disk." }, 404);
    }
    const files = readSafeLocalDirectory(sampleRepoDir);
    const report = analyzeRepositoryFiles(files, {
      sourceLabel: "sample-repo (Acme Payments)",
      sourceType: "sample-fixture",
    });
    const importRecord = store.saveImportRecord(report);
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
    const report = analyzeRepositoryFiles(files, {
      sourceLabel: path.basename(safeDir) || "local-project",
      sourceType: "local",
    });
    const importRecord = store.saveImportRecord(report);
    return c.json({ importRecord, report });
  });

  app.post("/api/import/github", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = GitHubImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid GitHub URL payload." }, 400);
    }

    try {
      const fetched = await fetchPublicGitHubRepoFiles(parsed.data.url, {
        fetchImpl: options.fetchImpl,
      });
      const report = analyzeRepositoryFiles(fetched.files, {
        sourceLabel: `${fetched.ref.owner}/${fetched.ref.repo}`,
        sourceType: "github",
        repositoryUrl: fetched.ref.normalizedUrl,
      });
      const importRecord = store.saveImportRecord(report);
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
      const importRecord = store.saveImportRecord(report);
      return c.json({ kind: "repo-analysis", importRecord, report });
    }

    if (!parsed.data.contentBase64) {
      return c.json({ error: "Provide contentBase64 or files array." }, 400);
    }

    const bytes = Uint8Array.from(Buffer.from(parsed.data.contentBase64, "base64"));
    const zip = await JSZip.loadAsync(bytes);

    // Check if archive is a packaged SkillForge bundle first
    if (zip.files["skillforge.json"] && zip.files["CHECKSUMS.sha256"]) {
      const versionMap = Object.fromEntries(
        store.listSkills().map((r) => [r.skill.id, r.skill.version]),
      );
      const verifyResult = await verifyAndUnpackSkillArchive(bytes, {
        existingSkillVersions: versionMap,
      });
      return c.json({ kind: "skill-package", verifyResult });
    }

    const virtualFiles: VirtualRepoFile[] = [];
    for (const [entryPath, zipEntry] of Object.entries(zip.files)) {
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
      const content = await zipEntry.async("string");
      virtualFiles.push({
        path: clean,
        content,
        sizeBytes: Buffer.byteLength(content, "utf8"),
      });
    }

    const report = analyzeRepositoryFiles(virtualFiles, {
      sourceLabel: parsed.data.filename,
      sourceType: "archive",
    });
    const importRecord = store.saveImportRecord(report);
    return c.json({ kind: "repo-analysis", importRecord, report });
  });

  app.get("/api/imports", (c) => {
    return c.json({ imports: store.listImportRecords(25) });
  });

  // Pack, export & roundtrip verify
  app.post("/api/skills/:id/pack", async (c) => {
    const id = c.req.param("id");
    const record = store.getSkill(id);
    if (!record) {
      return c.json({ error: `Skill '${id}' not found.` }, 404);
    }
    const versionMap = Object.fromEntries(
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
    );
    try {
      const packed = await packSkillPackage(record.skill, {
        existingSkillVersions: versionMap,
      });
      return c.json({
        packageFilename: packed.packageFilename,
        manifest: packed.manifest,
        checksums: packed.checksums,
        files: Object.keys(packed.files).sort(),
        archiveBase64: packed.archiveBase64,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to pack skill." }, 400);
    }
  });

  app.get("/api/skills/:id/export", (c) => {
    const id = c.req.param("id");
    const record = store.getSkill(id);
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
      store.listSkills().map((r) => [r.skill.id, r.skill.version]),
    );

    if (parsed.data.archiveBase64) {
      try {
        const bytes = Uint8Array.from(Buffer.from(parsed.data.archiveBase64, "base64"));
        const verifyResult = await verifyAndUnpackSkillArchive(bytes, {
          existingSkillVersions: versionMap,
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
