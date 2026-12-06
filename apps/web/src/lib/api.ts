import type {
  BenchmarkSuite,
  BundleVerifyResult,
  ContractTestResult,
  DependencyGraphReport,
  EvaluationRegressionReport,
  EvaluationReport,
  EvaluationTrendPoint,
  ExportTarget,
  ModelAdapterInfo,
  PackageSignature,
  PolicyEvaluationResult,
  PolicyProfileId,
  RepoAnalysisReport,
  SandboxStatus,
  SigningKeyPair,
  SkillCatalogRecord,
  SkillDiffReport,
  SkillLockfile,
  SkillPackage,
  SkillPolicyProfile,
  SkillVersionRecord,
  ValidationResult,
  WorkspaceRecord,
  WorkspaceReleaseBundle,
  WorkspaceSbom,
} from "@skillforge/core";

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  storeDriver?: string;
  sandbox: SandboxStatus;
  modelAdapters: ModelAdapterInfo[];
  workspaces?: WorkspaceRecord[];
}

export interface VerifyPackageResult {
  skill: SkillPackage;
  integrityVerified: boolean;
  checksumErrors: string[];
  signaturePresent: boolean;
  signatureVerified: boolean;
  signerFingerprint?: string;
  signatureErrors: string[];
  validation: ValidationResult;
  filesFound: string[];
}

let activeWorkspaceId = "default";

export function getActiveWorkspaceId(): string {
  return activeWorkspaceId;
}

export function setActiveWorkspaceId(workspaceId: string): void {
  activeWorkspaceId = workspaceId.trim() || "default";
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-SkillForge-Workspace": activeWorkspaceId,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Unexpected response from ${url} (${res.status}).`);
  }
  if (!res.ok) {
    const errObj = data as { error?: string; validation?: ValidationResult } | null;
    const err = new Error(errObj?.error ?? `Request failed (${res.status})`) as Error & {
      validation?: ValidationResult;
    };
    err.validation = errObj?.validation;
    throw err;
  }
  return data as T;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>("/api/health"),

  getSchema: () => requestJson<Record<string, unknown>>("/api/schema"),

  listSkills: (params?: {
    search?: string;
    category?: string;
    risk?: string;
    runtime?: string;
    sort?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.search) sp.set("search", params.search);
    if (params?.category && params.category !== "all") sp.set("category", params.category);
    if (params?.risk && params.risk !== "all") sp.set("risk", params.risk);
    if (params?.runtime && params.runtime !== "all") sp.set("runtime", params.runtime);
    if (params?.sort) sp.set("sort", params.sort);
    const qs = sp.toString();
    return requestJson<{ skills: SkillCatalogRecord[]; total: number }>(
      `/api/skills${qs ? `?${qs}` : ""}`,
    );
  },

  getSkillDetail: (id: string) =>
    requestJson<{
      record: SkillCatalogRecord;
      versions: SkillVersionRecord[];
      evaluations: EvaluationReport[];
    }>(`/api/skills/${encodeURIComponent(id)}`),

  createSkill: (manifest: SkillPackage, changelog?: string) =>
    requestJson<{ record: SkillCatalogRecord; validation: ValidationResult }>("/api/skills", {
      method: "POST",
      body: JSON.stringify({ manifest, changelog }),
    }),

  updateSkill: (id: string, manifest: SkillPackage, changelog?: string) =>
    requestJson<{
      record: SkillCatalogRecord;
      validation: ValidationResult;
      diff: SkillDiffReport | null;
    }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ manifest, changelog }),
    }),

  deleteSkill: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  getDiff: (id: string, from: string, to: string) =>
    requestJson<{ diff: SkillDiffReport }>(
      `/api/skills/${encodeURIComponent(id)}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),

  validatePayload: (payload: {
    manifest?: unknown;
    format?: "skillforge-json" | "skill-md" | "agents-md" | "claude-md" | "cursor-rules";
    content?: string;
    strictTestsRequired?: boolean;
  }) =>
    requestJson<{ validation: ValidationResult; parsedManifest?: SkillPackage }>("/api/validate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listBenchmarks: () =>
    requestJson<{
      suites: BenchmarkSuite[];
      evalConfigVersion: string;
      adapters: ModelAdapterInfo[];
    }>("/api/benchmarks"),

  evaluateSkill: (
    id: string,
    options?: {
      benchmarkId?: string;
      seed?: number;
      adapterMode?: "deterministic" | "llm";
    },
  ) =>
    requestJson<{
      report: EvaluationReport;
      sandboxStatus: SandboxStatus;
      workerPid: number;
    }>(`/api/skills/${encodeURIComponent(id)}/evaluate`, {
      method: "POST",
      body: JSON.stringify(options ?? {}),
    }),

  listEvaluations: (skillId?: string) =>
    requestJson<{ evaluations: EvaluationReport[] }>(
      `/api/evaluations${skillId ? `?skillId=${encodeURIComponent(skillId)}` : ""}`,
    ),

  getEvaluationTrends: (skillId?: string) =>
    requestJson<{ trends: EvaluationTrendPoint[] }>(
      `/api/evaluations/trends${skillId ? `?skillId=${encodeURIComponent(skillId)}` : ""}`,
    ),

  testContract: (id: string, input: unknown) =>
    requestJson<{ result: ContractTestResult }>(
      `/api/skills/${encodeURIComponent(id)}/contract-test`,
      {
        method: "POST",
        body: JSON.stringify({ input }),
      },
    ),

  getSkillLockfile: (id: string) =>
    requestJson<{ lockfile: SkillLockfile }>(`/api/skills/${encodeURIComponent(id)}/lock`),

  generateEphemeralKeyPair: () =>
    requestJson<{ keyPair: SigningKeyPair }>("/api/keys/ephemeral", {
      method: "POST",
    }),

  listAdversarialProbes: () =>
    requestJson<{
      probes: Array<{
        id: string;
        label: string;
        format: "skillforge-json" | "skill-md";
        content: string;
      }>;
    }>("/api/fixtures/adversarial"),

  listImports: () =>
    requestJson<{
      imports: Array<{
        id: string;
        sourceType: string;
        sourceLabel: string;
        filesScanned: number;
        proposedCount: number;
        createdAt: string;
        report: RepoAnalysisReport;
      }>;
    }>("/api/imports"),

  getGraph: () => requestJson<{ graph: DependencyGraphReport }>("/api/graph"),

  previewGraph: (skills: SkillPackage[]) =>
    requestJson<{ graph: DependencyGraphReport }>("/api/graph/preview", {
      method: "POST",
      body: JSON.stringify({ skills }),
    }),

  importSampleRepo: () =>
    requestJson<{ report: RepoAnalysisReport }>("/api/import/sample", {
      method: "POST",
    }),

  importGitHubRepo: (url: string) =>
    requestJson<{ report: RepoAnalysisReport; defaultBranch?: string }>("/api/import/github", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),

  importLocalDir: (directoryPath: string) =>
    requestJson<{ report: RepoAnalysisReport }>("/api/import/local", {
      method: "POST",
      body: JSON.stringify({ directoryPath }),
    }),

  importArchive: (payload: {
    filename: string;
    contentBase64?: string;
    files?: Array<{ path: string; content: string }>;
    expectedPublicKeyPem?: string;
  }) =>
    requestJson<
      | { kind: "repo-analysis"; report: RepoAnalysisReport }
      | { kind: "skill-package"; verifyResult: VerifyPackageResult }
    >("/api/import/archive", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  packSkill: (id: string, signingKey?: { privateKeyPem: string; publicKeyPem?: string }) =>
    requestJson<{
      packageFilename: string;
      manifest: SkillPackage;
      checksums: Record<string, string>;
      signature?: PackageSignature;
      files: string[];
      archiveBase64: string;
    }>(`/api/skills/${encodeURIComponent(id)}/pack`, {
      method: "POST",
      body: JSON.stringify(signingKey ?? {}),
    }),

  exportSkill: (id: string, target: ExportTarget) =>
    requestJson<{ filename: string; mediaType: string; content: string }>(
      `/api/skills/${encodeURIComponent(id)}/export?target=${encodeURIComponent(target)}`,
    ),

  verifyPackage: (payload: {
    archiveBase64?: string;
    skillpackJson?: string;
    expectedPublicKeyPem?: string;
  }) =>
    requestJson<{ verifyResult: VerifyPackageResult }>("/api/packages/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listWorkspaces: () => requestJson<{ workspaces: WorkspaceRecord[] }>("/api/workspaces"),

  createWorkspace: (payload: { id: string; name: string; description?: string }) =>
    requestJson<{ workspace: WorkspaceRecord }>("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getWorkspaceSbom: () => requestJson<{ sbom: WorkspaceSbom }>("/api/workspaces/sbom"),

  listPolicies: () => requestJson<{ profiles: SkillPolicyProfile[] }>("/api/policies"),

  checkPolicy: (id: string, options?: { profileId?: PolicyProfileId; archiveSigned?: boolean }) =>
    requestJson<{ policyResult: PolicyEvaluationResult }>(
      `/api/skills/${encodeURIComponent(id)}/policy-check`,
      {
        method: "POST",
        body: JSON.stringify(options ?? {}),
      },
    ),

  getRegressions: (id: string, options?: { baselineId?: string; currentId?: string }) => {
    const sp = new URLSearchParams();
    if (options?.baselineId) sp.set("baselineId", options.baselineId);
    if (options?.currentId) sp.set("currentId", options.currentId);
    const qs = sp.toString();
    return requestJson<{
      comparison: EvaluationRegressionReport | null;
      evaluations: EvaluationReport[];
    }>(`/api/skills/${encodeURIComponent(id)}/regressions${qs ? `?${qs}` : ""}`);
  },

  createWorkspaceBundle: (
    id: string,
    signingKey?: { privateKeyPem: string; publicKeyPem?: string },
  ) =>
    requestJson<{ bundle: WorkspaceReleaseBundle }>(
      `/api/skills/${encodeURIComponent(id)}/bundle`,
      {
        method: "POST",
        body: JSON.stringify(signingKey ?? {}),
      },
    ),

  verifyWorkspaceBundle: (bundle: WorkspaceReleaseBundle, expectedPublicKeyPem?: string) =>
    requestJson<{ verifyResult: BundleVerifyResult }>("/api/bundles/verify", {
      method: "POST",
      body: JSON.stringify({ bundle, expectedPublicKeyPem }),
    }),
};
