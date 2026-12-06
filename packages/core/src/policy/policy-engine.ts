import { buildDependencyGraph } from "../graph/dependency-graph.js";
import { validateSkillPackage } from "../schema/validator.js";
import type {
  DependencyGraphReport,
  EvaluationReport,
  PolicyEvaluationResult,
  PolicyFinding,
  PolicyProfileId,
  RiskClass,
  SkillPackage,
  SkillPolicyProfile,
} from "../types.js";

const RISK_ORDER: Record<RiskClass, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export const POLICY_PROFILES: SkillPolicyProfile[] = [
  {
    id: "strict-enterprise",
    name: "Strict Enterprise Release Gate",
    description:
      "Enforces signed releases, minimum evaluation composite score 85, zero unrestricted network or subprocess access, security assertions, and OSI-approved licenses.",
    maxRiskClass: "medium",
    forbidUnrestrictedNetwork: true,
    forbidUnrestrictedSubprocess: true,
    minCompositeScore: 85,
    requireSecurityTests: true,
    requireSignatureOnRelease: true,
    forbidDependencyCycles: true,
    allowedLicenses: ["MIT", "Apache-2.0", "BSD-3-Clause", "BSD-2-Clause", "ISC"],
  },
  {
    id: "standard-team",
    name: "Standard Team Gate",
    description:
      "Balanced production policy permitting high-risk declared tools with restricted scope, composite score >= 75, and healthy acyclic dependencies.",
    maxRiskClass: "high",
    forbidUnrestrictedNetwork: true,
    forbidUnrestrictedSubprocess: true,
    minCompositeScore: 75,
    requireSecurityTests: true,
    requireSignatureOnRelease: false,
    forbidDependencyCycles: true,
    allowedLicenses: ["MIT", "Apache-2.0", "BSD-3-Clause", "BSD-2-Clause", "ISC", "MPL-2.0"],
  },
  {
    id: "permissive-oss",
    name: "Permissive OSS Sandbox Gate",
    description:
      "Lightweight safety gate blocking critical vulnerabilities, dependency cycles, and unrestricted shell access while accommodating experimental tooling.",
    maxRiskClass: "high",
    forbidUnrestrictedNetwork: false,
    forbidUnrestrictedSubprocess: true,
    minCompositeScore: 60,
    requireSecurityTests: false,
    requireSignatureOnRelease: false,
    forbidDependencyCycles: true,
    allowedLicenses: [],
  },
];

export function resolvePolicyProfile(
  profileOrId: PolicyProfileId | SkillPolicyProfile = "standard-team",
): SkillPolicyProfile {
  if (typeof profileOrId !== "string") return profileOrId;
  const found = POLICY_PROFILES.find((p) => p.id === profileOrId);
  if (!found) {
    throw new Error(`Unknown policy profile '${profileOrId}'.`);
  }
  return found;
}

/**
 * Evaluates a SkillPackage against an organizational compliance & release gate policy profile.
 */
export function evaluateSkillPolicy(
  skill: SkillPackage,
  profileOrId: PolicyProfileId | SkillPolicyProfile = "standard-team",
  context: {
    latestEvaluation?: EvaluationReport;
    dependencyGraph?: DependencyGraphReport;
    archiveSigned?: boolean;
    existingSkillVersions?: Record<string, string>;
  } = {},
): PolicyEvaluationResult {
  const profile = resolvePolicyProfile(profileOrId);
  const findings: PolicyFinding[] = [];

  const validation = validateSkillPackage(skill, {
    existingSkillVersions: context.existingSkillVersions,
    strictTestsRequired: false,
  });

  if (!validation.valid) {
    findings.push({
      ruleId: "schema-validation",
      severity: "error",
      message: `Skill fails core validation with ${validation.summary.errorCount} error(s).`,
      remediation: "Resolve manifest schema, path, or security validation errors before release.",
    });
  }

  const graph = context.dependencyGraph ?? buildDependencyGraph([skill]);
  const skillNode = graph.nodes.find((n) => n.nodeType === "skill" && n.skillId === skill.id);
  const effectiveRisk = skillNode?.effectiveRisk ?? skill.permissions.riskClass;

  if (RISK_ORDER[effectiveRisk] > RISK_ORDER[profile.maxRiskClass]) {
    findings.push({
      ruleId: "max-risk-class",
      severity: "error",
      message: `Effective risk class '${effectiveRisk}' exceeds profile maximum '${profile.maxRiskClass}'.`,
      remediation:
        "Reduce direct or transitive filesystem/network/subprocess scopes or target a higher-privilege policy.",
    });
  }

  if (profile.forbidUnrestrictedNetwork && skill.permissions.network === "unrestricted") {
    findings.push({
      ruleId: "network-egress",
      severity: "error",
      message: "Unrestricted network egress is prohibited by this policy.",
      remediation:
        "Change permissions.network to 'none' or 'allowlist' with explicit allowed hosts.",
    });
  }

  if (profile.forbidUnrestrictedSubprocess && skill.permissions.subprocess === "unrestricted") {
    findings.push({
      ruleId: "subprocess-execution",
      severity: "error",
      message: "Unrestricted subprocess execution is prohibited by this policy.",
      remediation:
        "Change permissions.subprocess to 'none' or 'restricted' with an explicit executable allowlist.",
    });
  }

  if (profile.allowedLicenses.length > 0 && !profile.allowedLicenses.includes(skill.license)) {
    findings.push({
      ruleId: "license-allowlist",
      severity: "error",
      message: `License '${skill.license}' is not in allowlist [${profile.allowedLicenses.join(", ")}].`,
      remediation: "Set an approved SPDX license identifier on the package.",
    });
  }

  const hasSafetyTest = skill.tests.some(
    (t) => t.category === "safety" || t.assertNoNetwork || t.assertPermissionRespect,
  );
  if (profile.requireSecurityTests && !hasSafetyTest) {
    findings.push({
      ruleId: "security-test-coverage",
      severity: "error",
      message: "Policy requires at least one explicit safety or permission test case.",
      remediation:
        "Add a test with category='safety' or assertNoNetwork/assertPermissionRespect enabled.",
    });
  }

  if (profile.forbidDependencyCycles && graph.cycles.some((c) => c.includes(skill.id))) {
    findings.push({
      ruleId: "dependency-cycles",
      severity: "error",
      message: `Skill '${skill.id}' participates in a dependency cycle.`,
      remediation: "Break circular skill dependencies so the graph forms an acyclic DAG.",
    });
  }

  if (!context.latestEvaluation) {
    findings.push({
      ruleId: "minimum-eval-score",
      severity: "warning",
      message: `No recorded evaluation run yet; policy requires composite score >= ${profile.minCompositeScore}.`,
      remediation: "Run Evaluation Lab or 'skillforge test' to establish a baseline score.",
    });
  } else if (context.latestEvaluation.metrics.compositeScore < profile.minCompositeScore) {
    findings.push({
      ruleId: "minimum-eval-score",
      severity: "error",
      message: `Latest evaluation composite score (${context.latestEvaluation.metrics.compositeScore}) is below required ${profile.minCompositeScore}.`,
      remediation: "Address failing test cases, safety findings, or contract alignment issues.",
    });
  }

  if (profile.requireSignatureOnRelease) {
    if (context.archiveSigned === false) {
      findings.push({
        ruleId: "release-signature",
        severity: "error",
        message: "Strict release policy requires an Ed25519 signed package.",
        remediation:
          "Sign the archive using 'skillforge pack --sign <key.pem>' or ExportModal Ed25519 signing.",
      });
    } else if (context.archiveSigned === undefined) {
      findings.push({
        ruleId: "release-signature",
        severity: "warning",
        message:
          "Strict release policy requires Ed25519 signature verification when packing or importing release bundles.",
        remediation:
          "Sign release bundles via 'skillforge pack --sign' / 'skillforge bundle --sign'.",
      });
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const score = Math.max(0, Math.min(100, 100 - errorCount * 25 - warningCount * 8));

  return {
    skillId: skill.id,
    skillVersion: skill.version,
    profileId: profile.id,
    profileName: profile.name,
    passed: errorCount === 0,
    score,
    checkedAt: new Date().toISOString(),
    findings,
  };
}
