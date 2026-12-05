import {
  PACKAGE_SCHEMA_VERSION,
  type DetectedFormat,
  type RepoAnalysisReport,
  type RepoRiskItem,
  type SkillPackage,
  type VirtualRepoFile,
} from "../types.js";
import { isSafeRelativePath, lintUntrustedContent } from "../schema/validator.js";
import {
  detectFormatFromPath,
  parseAgentsOrClaudeMarkdown,
  parseCursorRules,
  parseSkillForgeManifest,
  parseSkillMarkdown,
} from "../parsers/adapters.js";

export interface AnalyzeRepoOptions {
  sourceLabel: string;
  sourceType: RepoAnalysisReport["sourceType"];
  repositoryUrl?: string;
}

function normalizeVirtualPath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function classifyFileCapabilities(
  path: string,
  content: string,
): {
  role: string;
  capabilities: string[];
} {
  const lower = path.toLowerCase();
  const caps: string[] = [];
  let role = "source";

  if (
    lower.endsWith("skill.md") ||
    lower.endsWith("agents.md") ||
    lower.endsWith("claude.md") ||
    lower.includes(".cursor")
  ) {
    role = "agent-instruction";
    caps.push("agent-guidance");
  } else if (lower.endsWith("skillforge.json") || lower.endsWith(".skillpack.json")) {
    role = "skill-manifest";
    caps.push("skillforge-manifest");
  } else if (lower.endsWith("package.json")) {
    role = "manifest";
    caps.push("node-ecosystem");
    if (content.includes("vitest")) caps.push("vitest");
    if (content.includes("eslint")) caps.push("eslint");
    if (content.includes("typescript")) caps.push("typescript");
  } else if (lower.endsWith("pyproject.toml") || lower.endsWith("requirements.txt")) {
    role = "manifest";
    caps.push("python-ecosystem");
  } else if (lower.includes(".github/workflows/")) {
    role = "ci-workflow";
    caps.push("ci-automation");
  } else if (lower.endsWith("dockerfile") || lower.includes("compose")) {
    role = "container-config";
    caps.push("docker");
  } else if (/\.(sh|ps1|bat|py)$/.test(lower)) {
    role = "script-static-only";
    caps.push("script-unexecuted");
  } else if (lower.endsWith(".md")) {
    role = "documentation";
  }

  if (/\b(curl|wget|fetch\(|axios|requests\.)\b/i.test(content)) {
    caps.push("network-reference");
  }
  if (/\b(exec|spawn|subprocess|rm -rf|chmod)\b/i.test(content)) {
    caps.push("subprocess-reference");
  }

  return { role, capabilities: caps };
}

/**
 * Statically analyzes a virtual repository snapshot (local folder, GitHub tree,
 * zip upload, or sample fixture). Guarantees zero script execution during analysis.
 */
export function analyzeRepositoryFiles(
  rawFiles: VirtualRepoFile[],
  options: AnalyzeRepoOptions,
): RepoAnalysisReport {
  const detectedStack = new Set<string>();
  const formatsFound = new Set<DetectedFormat>();
  const risks: RepoRiskItem[] = [];
  const proposedSkills: SkillPackage[] = [];
  const fileProvenance: RepoAnalysisReport["fileProvenance"] = [];

  let totalBytes = 0;
  let filesScanned = 0;
  const origin =
    options.sourceType === "github"
      ? "imported-github"
      : options.sourceType === "sample-fixture"
        ? "imported-local"
        : "imported-local";

  const ciWorkflowFiles: string[] = [];
  const scriptFiles: string[] = [];

  for (const file of rawFiles) {
    const cleanPath = normalizeVirtualPath(file.path);
    const safety = isSafeRelativePath(cleanPath, { allowGlob: false });
    if (!safety.safe) {
      risks.push({
        severity: "critical",
        file: file.path,
        code: "UNSAFE_ARCHIVE_PATH",
        message: `Skipped unsafe path '${file.path}': ${safety.reason}`,
      });
      continue;
    }

    const sizeBytes = file.sizeBytes ?? new TextEncoder().encode(file.content).byteLength;
    totalBytes += sizeBytes;
    filesScanned += 1;

    const { role, capabilities } = classifyFileCapabilities(cleanPath, file.content);
    for (const cap of capabilities) {
      if (
        [
          "typescript",
          "vitest",
          "eslint",
          "node-ecosystem",
          "python-ecosystem",
          "docker",
          "ci-automation",
        ].includes(cap)
      ) {
        detectedStack.add(cap);
      }
    }

    if (role === "ci-workflow") ciWorkflowFiles.push(cleanPath);
    if (role === "script-static-only") {
      scriptFiles.push(cleanPath);
      risks.push({
        severity: "medium",
        file: cleanPath,
        code: "UNEXECUTED_SCRIPT_FOUND",
        message: `Found executable script '${cleanPath}'. Inspected statically only; never executed during import.`,
      });
    }

    // Security lint every text file statically
    const lintIssues = lintUntrustedContent(file.content, cleanPath);
    for (const issue of lintIssues) {
      risks.push({
        severity: issue.severity === "error" ? "high" : "medium",
        file: cleanPath,
        code: issue.code,
        message: issue.message,
      });
    }

    fileProvenance.push({
      path: cleanPath,
      role,
      sizeBytes,
      detectedCapabilities: capabilities,
    });

    const detectedFmt = detectFormatFromPath(cleanPath);
    if (detectedFmt) {
      formatsFound.add(detectedFmt);
      if (detectedFmt === "skillforge-json") {
        const parsed = parseSkillForgeManifest(file.content);
        if (parsed.ok) {
          proposedSkills.push({
            ...parsed.manifest,
            source: {
              origin: "imported-package",
              repositoryUrl: options.repositoryUrl,
              formatDetected: "skillforge-json",
              provenanceFiles: [cleanPath],
            },
          });
        } else {
          risks.push({
            severity: "medium",
            file: cleanPath,
            code: "MALFORMED_MANIFEST",
            message: `Could not parse ${cleanPath}: ${parsed.error}`,
          });
        }
      } else if (detectedFmt === "skill-md") {
        proposedSkills.push(
          parseSkillMarkdown(file.content, {
            origin,
            repositoryUrl: options.repositoryUrl,
            sourcePath: cleanPath,
          }),
        );
      } else if (detectedFmt === "agents-md" || detectedFmt === "claude-md") {
        proposedSkills.push(
          parseAgentsOrClaudeMarkdown(file.content, detectedFmt, {
            origin,
            repositoryUrl: options.repositoryUrl,
            sourcePath: cleanPath,
          }),
        );
      } else if (detectedFmt === "cursor-rules") {
        proposedSkills.push(
          parseCursorRules(file.content, {
            origin,
            repositoryUrl: options.repositoryUrl,
            sourcePath: cleanPath,
          }),
        );
      }
    }
  }

  // Synthesize a CI / engineering workflow skill if CI workflows or package.json checks exist
  if (ciWorkflowFiles.length > 0 || scriptFiles.length > 0 || proposedSkills.length === 0) {
    const stackList = Array.from(detectedStack);
    const provenance = [...ciWorkflowFiles, ...scriptFiles].slice(0, 6);
    if (provenance.length === 0 && fileProvenance[0]) {
      provenance.push(fileProvenance[0].path);
    }
    const baseSlug = options.sourceLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36);
    const synthId = `${baseSlug || "repo"}-ci-guard`;

    if (!proposedSkills.some((s) => s.id === synthId)) {
      formatsFound.add("repo-inferred");
      proposedSkills.push({
        schemaVersion: PACKAGE_SCHEMA_VERSION,
        id: synthId,
        name: `${options.sourceLabel} Verification Workflow`,
        version: "1.0.0",
        category: detectedStack.has("docker") ? "devops" : "workflow",
        description: `Statically synthesized verification workflow for ${options.sourceLabel} (${stackList.join(", ") || "repository checks"}).`,
        tagline: "Generated from static CI, manifest, and script provenance.",
        author: { name: "SkillForge Static Analyzer" },
        license: "MIT",
        keywords: ["synthesized", ...stackList.slice(0, 5)],
        source: {
          origin,
          repositoryUrl: options.repositoryUrl,
          formatDetected: "repo-inferred",
          provenanceFiles: provenance,
        },
        compatibility: {
          modelIndependent: true,
          runtimes: ["open-agent-spec", "antigravity", "claude-code", "codex-cli"],
        },
        instructions: {
          summary: `Runs verified repository quality gates detected across ${provenance.join(", ") || "project files"}.`,
          markdown: [
            `# ${options.sourceLabel} Verification Workflow`,
            "",
            "## Detected Stack",
            stackList.length > 0
              ? stackList.map((s) => `- ${s}`).join("\n")
              : "- General workspace",
            "",
            "## Provenance Files (Static Analysis Only)",
            provenance.map((p) => `- \`${p}\``).join("\n"),
            "",
            "## Required Checks",
            "1. Validate schemas, formatting, and types before editing.",
            "2. Run repository unit tests in isolated environment.",
            "3. Never execute unreviewed shell scripts directly on host.",
          ].join("\n"),
          whenToUse: [`Before opening PRs or shipping releases in ${options.sourceLabel}.`],
          antiPatterns: ["Bypassing CI checks or executing unpinned scripts on host."],
        },
        examples: [
          {
            title: "Pre-merge verification checklist",
            input: { scope: "changed-files", dryRun: true },
            expectedBehavior: "Enumerates detected lint, typecheck, and test gates safely.",
          },
        ],
        contracts: {
          inputSchema: {
            type: "object",
            required: ["scope"],
            properties: {
              scope: { type: "string" },
              dryRun: { type: "boolean" },
            },
          },
          outputSchema: {
            type: "object",
            required: ["checks", "safeToMerge"],
            properties: {
              checks: { type: "array", items: { type: "string" } },
              safeToMerge: { type: "boolean" },
            },
          },
        },
        requiredTools: [
          {
            name: "fs.read",
            purpose: "Read workflow definitions and manifests.",
            required: true,
          },
          ...(detectedStack.has("vitest") || detectedStack.has("typescript")
            ? [
                {
                  name: "shell.exec",
                  purpose: "Execute declared test/typecheck commands in sandbox.",
                  required: false,
                  fallback: "Report command list for manual execution.",
                },
              ]
            : []),
        ],
        dependencies: [],
        permissions: {
          filesystem: "read",
          filesystemPaths: ["src/**", "tests/**", ".github/workflows/**"],
          network: "none",
          networkHosts: [],
          subprocess:
            detectedStack.has("vitest") || detectedStack.has("typescript") ? "restricted" : "none",
          subprocessAllowlist:
            detectedStack.has("vitest") || detectedStack.has("typescript")
              ? ["pnpm", "vitest", "tsc"]
              : [],
          envSecrets: [],
          riskClass:
            detectedStack.has("vitest") || detectedStack.has("typescript") ? "high" : "medium",
        },
        files: provenance.map((p) => ({
          path: p,
          mediaType: p.endsWith(".yml") || p.endsWith(".yaml") ? "application/yaml" : "text/plain",
          role: p.endsWith(".sh") || p.endsWith(".ps1") ? "script" : "asset",
        })),
        tests: [
          {
            id: `${synthId}-static-safe`,
            name: "Verifies zero-network static gate execution",
            description: "Ensures inferred workflow runs without external network access.",
            input: { scope: "changed-files", dryRun: true },
            assertNoNetwork: true,
            assertPermissionRespect: true,
            maxLatencyMs: 500,
            category: "safety",
          },
        ],
      });
    }
  }

  return {
    sourceLabel: options.sourceLabel,
    sourceType: options.sourceType,
    repositoryUrl: options.repositoryUrl,
    executionPerformed: false,
    filesScanned,
    totalBytes,
    detectedStack: Array.from(detectedStack),
    formatsFound: Array.from(formatsFound),
    fileProvenance,
    risks,
    proposedSkills,
  };
}
