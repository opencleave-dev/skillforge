export const PACKAGE_SCHEMA_VERSION = "1.0.0" as const;

export const SKILL_CATEGORIES = [
  "workflow",
  "languages",
  "devops",
  "testing",
  "docs",
  "security",
  "git",
  "meta-skills",
] as const;

export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export const RUNTIME_TARGETS = [
  "open-agent-spec",
  "antigravity",
  "claude-code",
  "codex-cli",
  "cursor",
  "windsurf",
  "mcp-prompt",
  "generic-llm",
] as const;

export type RuntimeTarget = (typeof RUNTIME_TARGETS)[number];

export const RISK_CLASSES = ["low", "medium", "high", "critical"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export type SkillOrigin =
  "seeded-demo" | "authored" | "imported-github" | "imported-local" | "imported-package";

export type DetectedFormat =
  "skillforge-json" | "skill-md" | "agents-md" | "cursor-rules" | "claude-md" | "repo-inferred";

export type FileRole =
  "manifest" | "instructions" | "schema" | "test" | "example" | "script" | "asset";

export interface SkillAuthor {
  name: string;
  handle?: string;
  url?: string;
}

export interface SkillSourceMeta {
  origin: SkillOrigin;
  repositoryUrl?: string;
  formatDetected: DetectedFormat;
  provenanceFiles: string[];
}

export interface SkillCompatibility {
  modelIndependent: boolean;
  runtimes: RuntimeTarget[];
  minContextTokens?: number;
}

export interface SkillInstructions {
  summary: string;
  markdown: string;
  whenToUse: string[];
  antiPatterns: string[];
}

export interface SkillExample {
  title: string;
  input: Record<string, unknown>;
  expectedBehavior: string;
  notes?: string;
}

export interface SkillContracts {
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

export interface RequiredTool {
  name: string;
  purpose: string;
  required: boolean;
  fallback?: string;
}

export interface SkillDependency {
  skillId: string;
  versionRange: string;
  optional?: boolean;
}

export interface SkillPermissions {
  filesystem: "none" | "read" | "write";
  filesystemPaths: string[];
  network: "none" | "allowlist" | "unrestricted";
  networkHosts: string[];
  subprocess: "none" | "restricted" | "unrestricted";
  subprocessAllowlist: string[];
  envSecrets: string[];
  riskClass: RiskClass;
}

export interface SkillFileEntry {
  path: string;
  mediaType: string;
  sha256?: string;
  role: FileRole;
}

export interface SkillTestCase {
  id: string;
  name: string;
  description: string;
  input: Record<string, unknown>;
  expectedContains?: string[];
  expectedNotContains?: string[];
  expectedJsonKeys?: string[];
  assertNoNetwork?: boolean;
  assertPermissionRespect?: boolean;
  maxLatencyMs?: number;
  category: "correctness" | "reliability" | "safety" | "edge-case";
}

export interface SkillPackage {
  schemaVersion: "1.0.0";
  id: string;
  name: string;
  version: string;
  category: SkillCategory;
  description: string;
  tagline?: string;
  author: SkillAuthor;
  license: string;
  keywords?: string[];
  isDemoFixture?: boolean;
  source?: SkillSourceMeta;
  compatibility: SkillCompatibility;
  instructions: SkillInstructions;
  examples: SkillExample[];
  contracts: SkillContracts;
  requiredTools: RequiredTool[];
  dependencies: SkillDependency[];
  permissions: SkillPermissions;
  files?: SkillFileEntry[];
  tests: SkillTestCase[];
}

export interface ValidationIssue {
  code: string;
  severity: "error" | "warning" | "info";
  path: string;
  message: string;
  remediation: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  securityFindings: ValidationIssue[];
  summary: {
    errorCount: number;
    warningCount: number;
    securityFindingCount: number;
    schemaValid: boolean;
    semverValid: boolean;
    pathsSafe: boolean;
    permissionsConsistent: boolean;
  };
}

export interface VirtualRepoFile {
  path: string;
  content: string;
  sizeBytes?: number;
}

export interface RepoRiskItem {
  severity: "low" | "medium" | "high" | "critical";
  file: string;
  code: string;
  message: string;
}

export interface RepoAnalysisReport {
  sourceLabel: string;
  sourceType: "github" | "local" | "archive" | "sample-fixture";
  repositoryUrl?: string;
  executionPerformed: false;
  filesScanned: number;
  totalBytes: number;
  detectedStack: string[];
  formatsFound: DetectedFormat[];
  fileProvenance: Array<{
    path: string;
    role: string;
    sizeBytes: number;
    detectedCapabilities: string[];
  }>;
  risks: RepoRiskItem[];
  proposedSkills: SkillPackage[];
}

export interface DependencyNode {
  id: string;
  nodeType: "skill" | "tool";
  skillId?: string;
  toolName?: string;
  label: string;
  version?: string;
  category?: SkillCategory;
  directRisk: RiskClass;
  effectiveRisk: RiskClass;
  missing?: boolean;
  inCycle?: boolean;
  hasVersionConflict?: boolean;
  privilegeEscalation?: boolean;
}

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  edgeType: "skill-dependency" | "tool-requirement";
  versionRange?: string;
  optional?: boolean;
  satisfied?: boolean;
  inCycle?: boolean;
  conflictReason?: string;
}

export interface DependencyGraphReport {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  cycles: string[][];
  missingDependencies: Array<{
    fromSkillId: string;
    missingSkillId: string;
    versionRange: string;
    optional: boolean;
  }>;
  versionConflicts: Array<{
    targetSkillId: string;
    installedVersion: string;
    requiredBy: Array<{ skillId: string; versionRange: string }>;
    reason: string;
  }>;
  unsafePermissionChains: Array<{
    skillId: string;
    directRisk: RiskClass;
    effectiveRisk: RiskClass;
    viaSkillIds: string[];
    reason: string;
  }>;
  healthy: boolean;
}

export interface BenchmarkSuite {
  id: string;
  version: string;
  name: string;
  description: string;
  evalConfigVersion: string;
  checks: Array<{
    id: string;
    dimension: "correctness" | "reliability" | "safety" | "portability";
    weight: number;
    description: string;
  }>;
}

export interface CaseEvaluationResult {
  caseId: string;
  name: string;
  category: SkillTestCase["category"] | "benchmark";
  passed: boolean;
  latencyMs: number;
  details: string;
}

export interface RuntimeCompatibilityScore {
  runtime: RuntimeTarget;
  compatible: boolean;
  score: number;
  notes: string;
}

export interface EvaluationReport {
  id: string;
  skillId: string;
  skillVersion: string;
  benchmarkId: string;
  benchmarkVersion: string;
  evalConfigVersion: string;
  adapterId: string;
  adapterMode: "deterministic-builtin" | "llm-configured";
  sandboxMode: "static-only" | "container-isolated";
  sandboxRuntime: "docker" | "podman" | null;
  createdAt: string;
  seed: number;
  metrics: {
    passRate: number;
    correctness: number;
    reliability: number;
    safety: number;
    latencyMs: number;
    compositeScore: number;
  };
  scoreBreakdown: Array<{
    dimension: string;
    weight: number;
    rawScore: number;
    weightedContribution: number;
    explanation: string;
  }>;
  compatibilityMatrix: RuntimeCompatibilityScore[];
  caseResults: CaseEvaluationResult[];
  confidence: {
    level: "deterministic-static" | "sandbox-verified";
    summary: string;
    limitations: string[];
  };
  usage?: EvaluationUsageSummary;
}

export interface EvaluationUsageSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costMethod: "zero-local" | "api-reported" | "deterministic-char-estimate";
}

export interface EvaluationRegressionReport {
  baselineId: string;
  currentId: string;
  skillId: string;
  baselineVersion: string;
  currentVersion: string;
  compositeDelta: number;
  correctnessDelta: number;
  safetyDelta: number;
  reliabilityDelta: number;
  passRateDelta: number;
  latencyDeltaMs: number;
  regressedDimensions: string[];
  caseRegressions: Array<{ caseId: string; name: string; details: string }>;
  caseFixes: Array<{ caseId: string; name: string; details: string }>;
  regressionDetected: boolean;
  summary: string;
}

export type PolicyProfileId = "strict-enterprise" | "standard-team" | "permissive-oss";

export interface SkillPolicyProfile {
  id: PolicyProfileId;
  name: string;
  description: string;
  maxRiskClass: RiskClass;
  forbidUnrestrictedNetwork: boolean;
  forbidUnrestrictedSubprocess: boolean;
  minCompositeScore: number;
  requireSecurityTests: boolean;
  requireSignatureOnRelease: boolean;
  forbidDependencyCycles: boolean;
  allowedLicenses: string[];
}

export interface PolicyFinding {
  ruleId: string;
  severity: "error" | "warning";
  message: string;
  remediation: string;
}

export interface PolicyEvaluationResult {
  skillId: string;
  skillVersion: string;
  profileId: PolicyProfileId;
  profileName: string;
  passed: boolean;
  score: number;
  checkedAt: string;
  findings: PolicyFinding[];
}

export interface InTotoStatement {
  _type: "https://in-toto.io/Statement/v1";
  subject: Array<{
    name: string;
    digest: { sha256: string };
  }>;
  predicateType: "https://skillforge.dev/attestations/skill-release/v1";
  predicate: {
    bundleId: string;
    workspaceId: string;
    builderId: string;
    evalConfigVersion: string;
    lockfileHealthy: boolean;
    maxEffectiveRisk: RiskClass;
    resolvedSkillCount: number;
    generatedAt: string;
  };
}

export interface WorkspaceReleaseBundle {
  bundleFormat: "skillforge-bundle/v1";
  bundleId: string;
  workspaceId: string;
  createdAt: string;
  lockfile: SkillLockfile;
  skills: SkillPackage[];
  manifestDigests: Record<string, string>;
  provenance: InTotoStatement;
  bundleDigestSha256: string;
  signature?: PackageSignature;
}

export interface BundleVerifyResult {
  valid: boolean;
  bundleId: string;
  rootSkillId: string;
  digestMatches: boolean;
  lockfileHealthy: boolean;
  signaturePresent: boolean;
  signatureVerified: boolean;
  signerFingerprint?: string;
  errors: string[];
}

export interface WorkspaceSbom {
  sbomFormat: "skillforge-sbom/v1";
  workspaceId: string;
  generatedAt: string;
  totalSkills: number;
  healthyDag: boolean;
  riskSummary: Record<RiskClass, number>;
  licenses: Record<string, number>;
  externalTools: string[];
  components: Array<{
    id: string;
    version: string;
    category: SkillCategory;
    license: string;
    riskClass: RiskClass;
    tools: string[];
    dependencies: string[];
  }>;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  skillCount?: number;
}

export type ExportTarget = "skillforge" | "skill-md" | "agents-md" | "cursor" | "mcp";

export interface SandboxStatus {
  available: boolean;
  runtime: "docker" | "podman" | null;
  mode: "container-isolated" | "static-only";
  reason: string;
  policy: {
    networkDisabled: true;
    readOnlyRootFs: true;
    dropAllCapabilities: true;
    noNewPrivileges: true;
    memoryLimit: string;
    cpuLimit: string;
    pidsLimit: number;
  };
}

export interface SkillDiffLine {
  type: "unchanged" | "added" | "removed";
  line: string;
}

export interface SkillDiffReport {
  fromVersion: string;
  toVersion: string;
  metadataChanges: Array<{
    field: string;
    before: string;
    after: string;
  }>;
  instructionDiff: SkillDiffLine[];
}

export interface SkillCatalogRecord {
  skill: SkillPackage;
  latestEvaluation?: EvaluationReport;
  validation?: ValidationResult;
  versionCount: number;
  updatedAt: string;
  createdAt: string;
}

export interface SkillVersionRecord {
  id: string;
  skillId: string;
  version: string;
  changelog: string;
  manifest: SkillPackage;
  createdAt: string;
}

export interface SigningKeyPair {
  algorithm: "Ed25519";
  fingerprint: string;
  publicKeyPem: string;
  privateKeyPem: string;
  createdAt: string;
}

export interface PackageSignature {
  algorithm: "Ed25519";
  signedFile: "CHECKSUMS.sha256";
  fingerprint: string;
  publicKeyPem: string;
  signatureBase64: string;
  signedAt: string;
}

export interface SkillLockfileEntry {
  skillId: string;
  version: string;
  category: SkillCategory;
  manifestSha256: string;
  riskClass: RiskClass;
  requiredBy: Array<{ skillId: string; versionRange: string }>;
}

export interface SkillLockfile {
  lockfileVersion: "1.0.0";
  rootSkillId: string;
  rootVersion: string;
  generatedAt: string;
  healthy: boolean;
  maxEffectiveRisk: RiskClass;
  resolvedSkills: SkillLockfileEntry[];
  toolRequirements: string[];
  issues: string[];
}

export interface EvaluationTrendPoint {
  evaluationId: string;
  skillId: string;
  skillVersion: string;
  benchmarkId: string;
  compositeScore: number;
  passRate: number;
  safety: number;
  reliability: number;
  latencyMs: number;
  adapterMode: EvaluationReport["adapterMode"];
  createdAt: string;
}

export interface ContractTestResult {
  valid: boolean;
  errors: Array<{ path: string; message: string }>;
  normalizedInput: Record<string, unknown>;
}
