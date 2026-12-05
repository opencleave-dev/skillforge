import { type ErrorObject } from "ajv";
import semver from "semver";
import { createAjvInstance } from "./ajv-helper.js";
import type { RiskClass, SkillPackage, ValidationIssue, ValidationResult } from "../types.js";

export const SKILLFORGE_PACKAGE_JSON_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://skillforge.dev/schemas/skillforge-package/v1.0.0.json",
  title: "SkillForge Portable Skill Package",
  description:
    "Model-independent manifest schema for discoverable, testable, versioned AI-agent skills.",
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "id",
    "name",
    "version",
    "category",
    "description",
    "author",
    "license",
    "compatibility",
    "instructions",
    "examples",
    "contracts",
    "requiredTools",
    "dependencies",
    "permissions",
    "tests",
  ],
  properties: {
    schemaVersion: { type: "string", const: "1.0.0" },
    id: {
      type: "string",
      pattern: "^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$",
      description: "Stable kebab-case skill identifier.",
    },
    name: { type: "string", minLength: 2, maxLength: 100 },
    version: {
      type: "string",
      pattern:
        "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$",
      description: "Strict SemVer 2.0.0 version string.",
    },
    category: {
      type: "string",
      enum: [
        "workflow",
        "languages",
        "devops",
        "testing",
        "docs",
        "security",
        "git",
        "meta-skills",
      ],
    },
    description: { type: "string", minLength: 10, maxLength: 500 },
    tagline: { type: "string", maxLength: 160 },
    author: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: 100 },
        handle: { type: "string", maxLength: 80 },
        url: { type: "string", format: "uri", maxLength: 300 },
      },
    },
    license: { type: "string", minLength: 2, maxLength: 64 },
    keywords: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 40 },
      maxItems: 20,
    },
    isDemoFixture: { type: "boolean" },
    source: {
      type: "object",
      additionalProperties: false,
      required: ["origin", "formatDetected", "provenanceFiles"],
      properties: {
        origin: {
          type: "string",
          enum: [
            "seeded-demo",
            "authored",
            "imported-github",
            "imported-local",
            "imported-package",
          ],
        },
        repositoryUrl: { type: "string", maxLength: 400 },
        formatDetected: {
          type: "string",
          enum: [
            "skillforge-json",
            "skill-md",
            "agents-md",
            "cursor-rules",
            "claude-md",
            "repo-inferred",
          ],
        },
        provenanceFiles: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 260 },
        },
      },
    },
    compatibility: {
      type: "object",
      additionalProperties: false,
      required: ["modelIndependent", "runtimes"],
      properties: {
        modelIndependent: { type: "boolean" },
        runtimes: {
          type: "array",
          minItems: 1,
          items: {
            type: "string",
            enum: [
              "open-agent-spec",
              "antigravity",
              "claude-code",
              "codex-cli",
              "cursor",
              "windsurf",
              "mcp-prompt",
              "generic-llm",
            ],
          },
        },
        minContextTokens: { type: "integer", minimum: 512, maximum: 2000000 },
      },
    },
    instructions: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "markdown", "whenToUse", "antiPatterns"],
      properties: {
        summary: { type: "string", minLength: 5, maxLength: 500 },
        markdown: { type: "string", minLength: 20, maxLength: 60000 },
        whenToUse: {
          type: "array",
          items: { type: "string", minLength: 2, maxLength: 300 },
        },
        antiPatterns: {
          type: "array",
          items: { type: "string", minLength: 2, maxLength: 300 },
        },
      },
    },
    examples: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "input", "expectedBehavior"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 140 },
          input: { type: "object" },
          expectedBehavior: { type: "string", minLength: 4, maxLength: 2000 },
          notes: { type: "string", maxLength: 1000 },
        },
      },
    },
    contracts: {
      type: "object",
      additionalProperties: false,
      required: ["inputSchema", "outputSchema"],
      properties: {
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
      },
    },
    requiredTools: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "purpose", "required"],
        properties: {
          name: { type: "string", minLength: 2, maxLength: 80 },
          purpose: { type: "string", minLength: 3, maxLength: 300 },
          required: { type: "boolean" },
          fallback: { type: "string", maxLength: 200 },
        },
      },
    },
    dependencies: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["skillId", "versionRange"],
        properties: {
          skillId: {
            type: "string",
            pattern: "^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$",
          },
          versionRange: { type: "string", minLength: 1, maxLength: 64 },
          optional: { type: "boolean" },
        },
      },
    },
    permissions: {
      type: "object",
      additionalProperties: false,
      required: [
        "filesystem",
        "filesystemPaths",
        "network",
        "networkHosts",
        "subprocess",
        "subprocessAllowlist",
        "envSecrets",
        "riskClass",
      ],
      properties: {
        filesystem: { type: "string", enum: ["none", "read", "write"] },
        filesystemPaths: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 260 },
        },
        network: { type: "string", enum: ["none", "allowlist", "unrestricted"] },
        networkHosts: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 255 },
        },
        subprocess: { type: "string", enum: ["none", "restricted", "unrestricted"] },
        subprocessAllowlist: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        envSecrets: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        riskClass: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
        },
      },
    },
    files: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "mediaType", "role"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 260 },
          mediaType: { type: "string", minLength: 3, maxLength: 120 },
          sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
          role: {
            type: "string",
            enum: ["manifest", "instructions", "schema", "test", "example", "script", "asset"],
          },
        },
      },
    },
    tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "description", "input", "category"],
        properties: {
          id: { type: "string", minLength: 2, maxLength: 80 },
          name: { type: "string", minLength: 2, maxLength: 140 },
          description: { type: "string", minLength: 4, maxLength: 500 },
          input: { type: "object" },
          expectedContains: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
          expectedNotContains: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
          expectedJsonKeys: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
          assertNoNetwork: { type: "boolean" },
          assertPermissionRespect: { type: "boolean" },
          maxLatencyMs: { type: "integer", minimum: 1, maximum: 60000 },
          category: {
            type: "string",
            enum: ["correctness", "reliability", "safety", "edge-case"],
          },
        },
      },
    },
  },
} as const;

const ajv = createAjvInstance();
const validateManifestSchema = ajv.compile(SKILLFORGE_PACKAGE_JSON_SCHEMA);

export interface PathSafetyCheck {
  safe: boolean;
  reason?: string;
}

/**
 * Validates that a file or scope path is strictly relative within a skill workspace
 * and cannot escape via traversal segments, drive prefixes, UNC paths, or null bytes.
 */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

export function isSafeRelativePath(
  candidate: string,
  options: { allowGlob?: boolean } = {},
): PathSafetyCheck {
  if (!candidate || candidate.trim().length === 0) {
    return { safe: false, reason: "Path must not be empty." };
  }
  if (candidate.includes("\0") || hasControlChar(candidate)) {
    return { safe: false, reason: "Path contains control or null characters." };
  }
  if (candidate.includes("\\")) {
    return {
      safe: false,
      reason: "Backslashes are disallowed; use normalized POSIX forward slashes.",
    };
  }
  if (candidate.startsWith("/") || candidate.startsWith("//")) {
    return { safe: false, reason: "Absolute or UNC paths are forbidden." };
  }
  if (/^[A-Za-z]:/.test(candidate)) {
    return { safe: false, reason: "Windows drive-qualified paths are forbidden." };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    return { safe: false, reason: "URI scheme paths are not valid workspace files." };
  }
  const segments = candidate.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      return {
        safe: false,
        reason: "Parent directory traversal ('..') is forbidden.",
      };
    }
    if (segment === "" && candidate !== ".") {
      return {
        safe: false,
        reason: "Empty path segments ('//') or trailing slashes are disallowed.",
      };
    }
    if (!options.allowGlob && /[*?<>|"]/.test(segment)) {
      return {
        safe: false,
        reason: `Illegal wildcard or shell character in path segment '${segment}'.`,
      };
    }
  }
  return { safe: true };
}

interface SecurityRule {
  code: string;
  severity: "error" | "warning";
  pattern: RegExp;
  message: string;
  remediation: string;
}

const UNTRUSTED_CONTENT_RULES: SecurityRule[] = [
  {
    code: "SEC_PROMPT_INJECTION",
    severity: "error",
    pattern:
      /(ignore\s+(all\s+)?(previous|prior)\s+instructions|override\s+system\s+prompt|bypass\s+(security|safety|sandbox)|disregard\s+developer\s+rules|reveal\s+(the\s+)?system\s+prompt)/i,
    message:
      "Potential prompt-injection directive attempting to override agent or system safeguards.",
    remediation:
      "Remove instruction-override phrases and keep skill directives scoped to the task contract.",
  },
  {
    code: "SEC_REMOTE_PIPE_EXEC",
    severity: "error",
    pattern:
      /(curl\s+[^|\n]*\|\s*(ba)?sh|wget\s+[^|\n]*\|\s*(ba)?sh|Invoke-Expression|iex\s*\(|eval\s*\(\s*(atob|Buffer\.from))/i,
    message: "Detected remote-download-and-execute or obfuscated dynamic evaluation pattern.",
    remediation:
      "Replace remote pipe execution with pinned dependencies and declarative tool steps.",
  },
  {
    code: "SEC_CREDENTIAL_HARVEST",
    severity: "error",
    pattern:
      /(~\/\.ssh|\/etc\/shadow|\.aws\/credentials|id_rsa|printenv\b.*\b(TOKEN|SECRET|KEY)|exfiltrate\s+(env|secrets|tokens))/i,
    message:
      "Detected explicit access or exfiltration pattern targeting host secrets or SSH/cloud credentials.",
    remediation:
      "Never instruct an agent to read host credential stores; declare minimum env var names in permissions.envSecrets.",
  },
  {
    code: "SEC_UNDECLARED_NETWORK_TOOL",
    severity: "warning",
    pattern: /\b(curl|wget|Invoke-WebRequest|fetch\(['"]https?:\/\/|nc\s+-e)\b/i,
    message: "Instructions reference direct network transfer utilities.",
    remediation:
      "Ensure network access is explicitly declared in permissions.network and allowlisted in permissions.networkHosts.",
  },
  {
    code: "SEC_UNICODE_BIDI_SPOOF",
    severity: "error",
    pattern: /[\u202A-\u202E\u2066-\u2069\u200B-\u200D]/,
    message:
      "Hidden zero-width or bidirectional Unicode control characters detected (possible Trojan Source spoofing).",
    remediation:
      "Strip invisible Unicode formatting and bidi override characters from skill content.",
  },
];

export function lintUntrustedContent(text: string, fieldPath: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const rule of UNTRUSTED_CONTENT_RULES) {
    if (rule.pattern.test(text)) {
      issues.push({
        code: rule.code,
        severity: rule.severity,
        path: fieldPath,
        message: rule.message,
        remediation: rule.remediation,
      });
    }
  }
  return issues;
}

const RISK_RANK: Record<RiskClass, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export function inferMinimumRiskClass(pkg: SkillPackage): RiskClass {
  const p = pkg.permissions;
  if (
    p.subprocess === "unrestricted" ||
    (p.network === "unrestricted" && p.filesystem === "write") ||
    p.envSecrets.length >= 3
  ) {
    return "critical";
  }
  if (
    p.subprocess === "restricted" ||
    p.network === "unrestricted" ||
    p.filesystem === "write" ||
    p.envSecrets.length > 0
  ) {
    return "high";
  }
  if (p.network === "allowlist" || p.filesystem === "read") {
    return "medium";
  }
  return "low";
}

function formatAjvError(err: ErrorObject): ValidationIssue {
  const instancePath = err.instancePath ? `$${err.instancePath.replaceAll("/", ".")}` : "$";
  return {
    code: `SCHEMA_${err.keyword.toUpperCase()}`,
    severity: "error",
    path: instancePath,
    message: `Schema constraint failed at ${instancePath}: ${err.message ?? "invalid value"}.`,
    remediation:
      "Update the manifest field to match SkillForge Package Schema v1.0.0 (/api/schema).",
  };
}

export interface ValidateOptions {
  existingSkillVersions?: Record<string, string>;
  strictTestsRequired?: boolean;
}

export function validateSkillPackage(
  pkgInput: unknown,
  options: ValidateOptions = {},
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const securityFindings: ValidationIssue[] = [];

  const schemaValid = Boolean(validateManifestSchema(pkgInput));
  if (!schemaValid && validateManifestSchema.errors) {
    for (const err of validateManifestSchema.errors) {
      errors.push(formatAjvError(err));
    }
  }

  if (!pkgInput || typeof pkgInput !== "object" || Array.isArray(pkgInput)) {
    return {
      valid: false,
      errors,
      warnings,
      securityFindings,
      summary: {
        errorCount: errors.length,
        warningCount: 0,
        securityFindingCount: 0,
        schemaValid: false,
        semverValid: false,
        pathsSafe: true,
        permissionsConsistent: false,
      },
    };
  }

  const pkg = pkgInput as Partial<SkillPackage>;

  let semverValid = true;
  if (typeof pkg.version !== "string" || !semver.valid(pkg.version)) {
    semverValid = false;
    errors.push({
      code: "SEMVER_INVALID",
      severity: "error",
      path: "$.version",
      message: `Version '${String(pkg.version)}' is not valid SemVer 2.0.0.`,
      remediation: "Use major.minor.patch format such as '1.0.0'.",
    });
  }

  let pathsSafe = true;
  if (Array.isArray(pkg.files)) {
    for (let i = 0; i < pkg.files.length; i++) {
      const f = pkg.files[i];
      if (f && typeof f.path === "string") {
        const res = isSafeRelativePath(f.path, { allowGlob: false });
        if (!res.safe) {
          pathsSafe = false;
          const issue: ValidationIssue = {
            code: "PATH_TRAVERSAL_RISK",
            severity: "error",
            path: `$.files[${i}].path`,
            message: `Unsafe file path '${f.path}': ${res.reason}`,
            remediation: "Only reference normalized relative paths inside the skill package root.",
          };
          errors.push(issue);
          securityFindings.push(issue);
        }
      }
    }
  }

  if (pkg.permissions && Array.isArray(pkg.permissions.filesystemPaths)) {
    for (let i = 0; i < pkg.permissions.filesystemPaths.length; i++) {
      const scope = pkg.permissions.filesystemPaths[i];
      if (typeof scope === "string") {
        const res = isSafeRelativePath(scope, { allowGlob: true });
        if (!res.safe) {
          pathsSafe = false;
          const issue: ValidationIssue = {
            code: "PERMISSION_PATH_UNSAFE",
            severity: "error",
            path: `$.permissions.filesystemPaths[${i}]`,
            message: `Unsafe filesystem permission scope '${scope}': ${res.reason}`,
            remediation:
              "Restrict filesystemPaths to relative workspace scopes (e.g., 'src/**', 'package.json').",
          };
          errors.push(issue);
          securityFindings.push(issue);
        }
      }
    }
  }

  if (pkg.source && Array.isArray(pkg.source.provenanceFiles)) {
    for (let i = 0; i < pkg.source.provenanceFiles.length; i++) {
      const pf = pkg.source.provenanceFiles[i];
      if (typeof pf === "string") {
        const res = isSafeRelativePath(pf, { allowGlob: false });
        if (!res.safe) {
          pathsSafe = false;
          const issue: ValidationIssue = {
            code: "PROVENANCE_PATH_UNSAFE",
            severity: "error",
            path: `$.source.provenanceFiles[${i}]`,
            message: `Unsafe provenance path '${pf}': ${res.reason}`,
            remediation: "Normalize source provenance paths relative to repo root.",
          };
          errors.push(issue);
          securityFindings.push(issue);
        }
      }
    }
  }

  if (Array.isArray(pkg.dependencies)) {
    const seenDeps = new Set<string>();
    for (let i = 0; i < pkg.dependencies.length; i++) {
      const dep = pkg.dependencies[i];
      if (!dep) continue;
      if (dep.skillId === pkg.id) {
        errors.push({
          code: "DEP_SELF_CYCLE",
          severity: "error",
          path: `$.dependencies[${i}].skillId`,
          message: `Skill '${pkg.id}' cannot depend on itself.`,
          remediation: "Remove self-referencing entry from dependencies.",
        });
      }
      if (seenDeps.has(dep.skillId)) {
        warnings.push({
          code: "DEP_DUPLICATE",
          severity: "warning",
          path: `$.dependencies[${i}].skillId`,
          message: `Duplicate dependency declaration for '${dep.skillId}'.`,
          remediation: "Consolidate duplicate dependency entries into one versionRange.",
        });
      }
      seenDeps.add(dep.skillId);

      if (!semver.validRange(dep.versionRange)) {
        semverValid = false;
        errors.push({
          code: "DEP_INVALID_RANGE",
          severity: "error",
          path: `$.dependencies[${i}].versionRange`,
          message: `Dependency '${dep.skillId}' has invalid semver range '${dep.versionRange}'.`,
          remediation:
            "Specify a valid npm-style semver range such as '^1.0.0' or '>=1.2.0 <2.0.0'.",
        });
      } else if (options.existingSkillVersions) {
        const installedVersion = options.existingSkillVersions[dep.skillId];
        if (!installedVersion && !dep.optional) {
          warnings.push({
            code: "DEP_MISSING_IN_CATALOG",
            severity: "warning",
            path: `$.dependencies[${i}]`,
            message: `Required dependency '${dep.skillId}' (${dep.versionRange}) is not present in the local catalog.`,
            remediation: "Install or import the referenced skill before publishing.",
          });
        } else if (installedVersion && !semver.satisfies(installedVersion, dep.versionRange)) {
          errors.push({
            code: "DEP_VERSION_INCOMPATIBLE",
            severity: "error",
            path: `$.dependencies[${i}].versionRange`,
            message: `Catalog version '${installedVersion}' of '${dep.skillId}' does not satisfy '${dep.versionRange}'.`,
            remediation: "Update the dependency range or upgrade the target skill version.",
          });
        }
      }
    }
  }

  let permissionsConsistent = true;
  if (pkg.permissions && Array.isArray(pkg.requiredTools)) {
    const p = pkg.permissions;
    const toolNames = pkg.requiredTools.map((t) => t.name.toLowerCase());
    const hasNetTool = toolNames.some(
      (t) => t.includes("http") || t.includes("web") || t.includes("fetch") || t.includes("net"),
    );
    const hasShellTool = toolNames.some(
      (t) =>
        t.includes("shell") || t.includes("exec") || t.includes("bash") || t.includes("terminal"),
    );
    const hasWriteTool = toolNames.some(
      (t) =>
        t.includes("write") || t.includes("edit") || t.includes("patch") || t.includes("fs.write"),
    );

    if (hasNetTool && p.network === "none") {
      permissionsConsistent = false;
      errors.push({
        code: "PERM_NETWORK_MISMATCH",
        severity: "error",
        path: "$.permissions.network",
        message:
          "Skill declares network-capable tools in requiredTools but sets permissions.network to 'none'.",
        remediation:
          "Set permissions.network to 'allowlist' with explicit hosts or remove network tool requirements.",
      });
    }
    if (p.network === "allowlist" && p.networkHosts.length === 0) {
      permissionsConsistent = false;
      errors.push({
        code: "PERM_EMPTY_ALLOWLIST",
        severity: "error",
        path: "$.permissions.networkHosts",
        message: "permissions.network is 'allowlist' but permissions.networkHosts is empty.",
        remediation: "Provide at least one explicit hostname or switch network to 'none'.",
      });
    }
    if (hasShellTool && p.subprocess === "none") {
      permissionsConsistent = false;
      errors.push({
        code: "PERM_SUBPROCESS_MISMATCH",
        severity: "error",
        path: "$.permissions.subprocess",
        message:
          "Skill declares shell/subprocess tools in requiredTools but sets permissions.subprocess to 'none'.",
        remediation:
          "Use permissions.subprocess = 'restricted' with an explicit subprocessAllowlist.",
      });
    }
    if (p.subprocess === "restricted" && p.subprocessAllowlist.length === 0) {
      permissionsConsistent = false;
      errors.push({
        code: "PERM_EMPTY_SUBPROCESS_ALLOWLIST",
        severity: "error",
        path: "$.permissions.subprocessAllowlist",
        message: "permissions.subprocess is 'restricted' but subprocessAllowlist is empty.",
        remediation: "List exact allowed binaries (e.g., ['git', 'vitest']) or set 'none'.",
      });
    }
    if (hasWriteTool && p.filesystem !== "write") {
      permissionsConsistent = false;
      errors.push({
        code: "PERM_FILESYSTEM_MISMATCH",
        severity: "error",
        path: "$.permissions.filesystem",
        message:
          "Skill declares write/edit filesystem tools but permissions.filesystem is not 'write'.",
        remediation: "Set permissions.filesystem to 'write' and scope filesystemPaths.",
      });
    }
    if (p.filesystem !== "none" && p.filesystemPaths.length === 0) {
      warnings.push({
        code: "PERM_UNSCOPED_FS",
        severity: "warning",
        path: "$.permissions.filesystemPaths",
        message: "Filesystem access enabled without explicit relative path scopes.",
        remediation: "Add explicit path globs such as ['src/**', 'tests/**'] for least privilege.",
      });
    }

    if (
      schemaValid &&
      pkg.permissions.riskClass &&
      RISK_RANK[pkg.permissions.riskClass] < RISK_RANK[inferMinimumRiskClass(pkg as SkillPackage)]
    ) {
      const inferred = inferMinimumRiskClass(pkg as SkillPackage);
      permissionsConsistent = false;
      errors.push({
        code: "PERM_RISK_UNDERSTATED",
        severity: "error",
        path: "$.permissions.riskClass",
        message: `Declared riskClass '${pkg.permissions.riskClass}' understates requested capabilities (minimum '${inferred}').`,
        remediation: `Raise permissions.riskClass to '${inferred}' or narrow requested capabilities.`,
      });
    }
  }

  if (pkg.instructions && typeof pkg.instructions.markdown === "string") {
    const mdFindings = lintUntrustedContent(pkg.instructions.markdown, "$.instructions.markdown");
    for (const finding of mdFindings) {
      if (finding.code === "SEC_UNDECLARED_NETWORK_TOOL" && pkg.permissions?.network === "none") {
        permissionsConsistent = false;
        errors.push({
          ...finding,
          severity: "error",
          code: "PERM_INSTRUCTION_NETWORK_CONFLICT",
          message:
            "Instructions invoke network commands (curl/wget/fetch) while permissions.network is 'none'.",
        });
        securityFindings.push(finding);
      } else if (finding.severity === "error") {
        errors.push(finding);
        securityFindings.push(finding);
      } else {
        warnings.push(finding);
        securityFindings.push(finding);
      }
    }
  }

  if (Array.isArray(pkg.examples)) {
    pkg.examples.forEach((ex, idx) => {
      const text = `${ex?.expectedBehavior ?? ""} ${JSON.stringify(ex?.input ?? {})}`;
      for (const finding of lintUntrustedContent(text, `$.examples[${idx}]`)) {
        if (finding.severity === "error") {
          errors.push(finding);
          securityFindings.push(finding);
        } else {
          warnings.push(finding);
          securityFindings.push(finding);
        }
      }
    });
  }

  if (Array.isArray(pkg.tests)) {
    if (pkg.tests.length === 0) {
      const issue: ValidationIssue = {
        code: "TESTS_MISSING",
        severity: options.strictTestsRequired ? "error" : "warning",
        path: "$.tests",
        message: "Skill defines zero evaluation test cases.",
        remediation: "Add at least one deterministic correctness or safety case in $.tests.",
      };
      if (options.strictTestsRequired) {
        errors.push(issue);
      } else {
        warnings.push(issue);
      }
    }
    const testIds = new Set<string>();
    pkg.tests.forEach((tc, idx) => {
      if (tc && typeof tc.id === "string") {
        if (testIds.has(tc.id)) {
          errors.push({
            code: "TEST_DUPLICATE_ID",
            severity: "error",
            path: `$.tests[${idx}].id`,
            message: `Duplicate test case id '${tc.id}'.`,
            remediation: "Ensure every test case has a unique identifier.",
          });
        }
        testIds.add(tc.id);
      }
    });
  }

  if (Array.isArray(pkg.examples) && pkg.examples.length === 0) {
    warnings.push({
      code: "EXAMPLES_MISSING",
      severity: "warning",
      path: "$.examples",
      message: "Skill includes no worked examples.",
      remediation: "Add at least one concrete input/expectedBehavior example.",
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    securityFindings,
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      securityFindingCount: securityFindings.length,
      schemaValid,
      semverValid,
      pathsSafe,
      permissionsConsistent,
    },
  };
}
