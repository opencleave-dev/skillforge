import yaml from "yaml";
import {
  PACKAGE_SCHEMA_VERSION,
  RUNTIME_TARGETS,
  SKILL_CATEGORIES,
  type DetectedFormat,
  type RequiredTool,
  type SkillCategory,
  type SkillOrigin,
  type SkillPackage,
  type SkillPermissions,
} from "../types.js";
import { inferMinimumRiskClass } from "../schema/validator.js";

function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (cleaned.length < 3) {
    return `${cleaned || "skill"}-pkg`;
  }
  return cleaned;
}

function inferCategoryFromText(text: string): SkillCategory {
  const lower = text.toLowerCase();
  if (/(security|secret|ssrf|vuln|audit|cve|auth|injection)/.test(lower)) {
    return "security";
  }
  if (/(vitest|jest|playwright|pytest|test|regression|fuzz|assert)/.test(lower)) {
    return "testing";
  }
  if (/(docker|kubernetes|terraform|ci\/cd|github actions|deploy|container)/.test(lower)) {
    return "devops";
  }
  if (/(git|commit|branch|rebase|merge|pull request|changelog)/.test(lower)) {
    return "git";
  }
  if (/(typescript|python|rust|go|java|refactor|lint|eslint)/.test(lower)) {
    return "languages";
  }
  if (/(readme|adr|docs|documentation|openapi|changelog)/.test(lower)) {
    return "docs";
  }
  if (/(skill|meta|prompt|benchmark|eval)/.test(lower)) {
    return "meta-skills";
  }
  return "workflow";
}

function detectToolsAndPermissionsFromText(
  text: string,
  provenanceFiles: string[],
): { requiredTools: RequiredTool[]; permissions: SkillPermissions } {
  const tools: RequiredTool[] = [
    {
      name: "fs.read",
      purpose: "Inspect repository files, schemas, and configurations.",
      required: true,
    },
  ];
  let filesystem: SkillPermissions["filesystem"] = "read";
  let network: SkillPermissions["network"] = "none";
  const networkHosts: string[] = [];
  let subprocess: SkillPermissions["subprocess"] = "none";
  const subprocessAllowlist: string[] = [];
  const envSecrets: string[] = [];

  if (/\b(edit|write|create|patch|update)\s+(file|files|code|tests|docs)/i.test(text)) {
    filesystem = "write";
    tools.push({
      name: "fs.write",
      purpose: "Apply scoped edits to target project files.",
      required: false,
      fallback: "Produce a unified diff patch for manual review.",
    });
  }

  if (/\b(git\s+(diff|status|log|commit|branch)|pull request)\b/i.test(text)) {
    tools.push({
      name: "git.cli",
      purpose: "Inspect diffs, status, and branch history.",
      required: false,
      fallback: "Read modified files directly via fs.read.",
    });
    subprocess = "restricted";
    subprocessAllowlist.push("git");
  }

  if (/\b(pnpm|npm|vitest|pytest|eslint|tsc|cargo|go\s+test|shell|bash)\b/i.test(text)) {
    tools.push({
      name: "shell.exec",
      purpose: "Run project checks, linters, and deterministic tests.",
      required: false,
      fallback: "Report static checks and let user execute commands manually.",
    });
    subprocess = "restricted";
    for (const cmd of ["pnpm", "npm", "vitest", "tsc", "eslint", "pytest", "cargo", "go"]) {
      if (new RegExp(`\\b${cmd}\\b`, "i").test(text) && !subprocessAllowlist.includes(cmd)) {
        subprocessAllowlist.push(cmd);
      }
    }
    if (subprocessAllowlist.length === 0) {
      subprocessAllowlist.push("pnpm", "npm");
    }
  }

  const urlMatches = text.match(/https?:\/\/([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g) ?? [];
  if (/\b(curl|wget|fetch|http|api)\b/i.test(text) && urlMatches.length > 0) {
    tools.push({
      name: "http.fetch",
      purpose: "Fetch declared documentation or registry metadata.",
      required: false,
      fallback: "Use local cached documentation.",
    });
    const hosts = Array.from(
      new Set(
        urlMatches
          .map((u) => {
            try {
              return new URL(u).hostname;
            } catch {
              return "";
            }
          })
          .filter(Boolean),
      ),
    );
    if (hosts.length > 0) {
      network = "allowlist";
      networkHosts.push(...hosts.slice(0, 6));
    }
  }

  const envMatches = text.match(/\b([A-Z][A-Z0-9_]{2,}_(?:TOKEN|KEY|SECRET|URL))\b/g) ?? [];
  for (const name of envMatches) {
    if (!envSecrets.includes(name)) {
      envSecrets.push(name);
    }
  }

  const permissions: SkillPermissions = {
    filesystem,
    filesystemPaths: provenanceFiles.length > 0 ? ["src/**", "tests/**", "docs/**"] : ["**"],
    network,
    networkHosts,
    subprocess,
    subprocessAllowlist,
    envSecrets,
    riskClass: "low",
  };
  const dummy = { permissions } as SkillPackage;
  permissions.riskClass = inferMinimumRiskClass(dummy);
  return { requiredTools: tools, permissions };
}

function splitFrontmatter(raw: string): {
  frontmatter: Record<string, unknown> | null;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: null, body: raw.trim() };
  }
  try {
    const parsed = yaml.parse(match[1] ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        frontmatter: parsed as Record<string, unknown>,
        body: (match[2] ?? "").trim(),
      };
    }
  } catch {
    // Fall back to treating raw content as markdown body
  }
  return { frontmatter: null, body: raw.trim() };
}

function extractHeadingBullets(markdown: string, headingRegex: RegExp): string[] {
  const lines = markdown.split(/\r?\n/);
  const items: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (/^#{1,4}\s+/.test(line)) {
      inSection = headingRegex.test(line);
      continue;
    }
    if (inSection) {
      const bullet = line.match(/^\s*[-*]\s+(.+)$/);
      if (bullet && bullet[1]) {
        items.push(bullet[1].trim());
      }
    }
  }
  return items;
}

export interface ParseAdapterOptions {
  origin?: SkillOrigin;
  repositoryUrl?: string;
  sourcePath?: string;
}

export function parseSkillMarkdown(
  content: string,
  options: ParseAdapterOptions = {},
): SkillPackage {
  const { frontmatter, body } = splitFrontmatter(content);
  const headingMatch = body.match(/^#\s+(.+)$/m);
  const rawName =
    (typeof frontmatter?.name === "string" && frontmatter.name) ||
    headingMatch?.[1]?.trim() ||
    (options.sourcePath ? options.sourcePath.replace(/\.md$/i, "") : "Imported Skill");

  const id = slugify((typeof frontmatter?.id === "string" && frontmatter.id) || rawName);
  const description =
    (typeof frontmatter?.description === "string" &&
      frontmatter.description.length >= 10 &&
      frontmatter.description) ||
    `Imported agent skill '${rawName}' parsed statically from ${options.sourcePath ?? "SKILL.md"}.`;

  const rawCategory = typeof frontmatter?.category === "string" ? frontmatter.category : "";
  const category: SkillCategory = (SKILL_CATEGORIES as readonly string[]).includes(rawCategory)
    ? (rawCategory as SkillCategory)
    : inferCategoryFromText(`${rawName}\n${description}\n${body}`);

  const provenance = [options.sourcePath ?? "SKILL.md"];
  const { requiredTools, permissions } = detectToolsAndPermissionsFromText(body, provenance);

  const whenToUse = extractHeadingBullets(body, /when\s+to\s+use|triggers|scope/i);
  const antiPatterns = extractHeadingBullets(body, /anti[-\s]?patterns|do\s+not|don't|avoid/i);

  const version =
    typeof frontmatter?.version === "string" && /^\d+\.\d+\.\d+/.test(frontmatter.version)
      ? frontmatter.version
      : "1.0.0";

  const dependencies: SkillPackage["dependencies"] = [];
  if (Array.isArray(frontmatter?.dependencies)) {
    for (const dep of frontmatter.dependencies) {
      if (typeof dep === "string") {
        const [rawId, rawRange] = dep.split("@");
        if (rawId) {
          dependencies.push({
            skillId: slugify(rawId),
            versionRange: rawRange?.trim() || "^1.0.0",
          });
        }
      } else if (dep && typeof dep === "object" && !Array.isArray(dep)) {
        const obj = dep as Record<string, unknown>;
        if (typeof obj.skillId === "string" && typeof obj.versionRange === "string") {
          dependencies.push({
            skillId: slugify(obj.skillId),
            versionRange: obj.versionRange,
            optional: Boolean(obj.optional),
          });
        }
      }
    }
  }

  const safeBody =
    body.length >= 20
      ? body
      : `${body}\n\nFollow the ${rawName} workflow carefully and validate outputs against project checks.`;

  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id,
    name: rawName.slice(0, 100),
    version,
    category,
    description: description.slice(0, 500),
    tagline: `Portable skill imported from ${options.sourcePath ?? "SKILL.md"}.`,
    author: {
      name:
        typeof frontmatter?.author === "string"
          ? frontmatter.author
          : "Imported Repository Maintainer",
    },
    license: typeof frontmatter?.license === "string" ? frontmatter.license : "MIT",
    keywords: Array.isArray(frontmatter?.tags)
      ? frontmatter.tags.filter((t): t is string => typeof t === "string").slice(0, 10)
      : [category, "imported"],
    source: {
      origin: options.origin ?? "imported-local",
      repositoryUrl: options.repositoryUrl,
      formatDetected: "skill-md",
      provenanceFiles: provenance,
    },
    compatibility: {
      modelIndependent: true,
      runtimes: ["open-agent-spec", "antigravity", "claude-code", "codex-cli", "cursor"],
    },
    instructions: {
      summary: description.slice(0, 480),
      markdown: safeBody,
      whenToUse:
        whenToUse.length > 0
          ? whenToUse
          : [`Invoke ${rawName} when working on ${category} tasks matching ${id}.`],
      antiPatterns:
        antiPatterns.length > 0
          ? antiPatterns
          : ["Do not execute unverified shell scripts without sandbox isolation."],
    },
    examples: [
      {
        title: `Standard ${rawName} execution`,
        input: { task: `Apply ${rawName} guidelines to target files`, targetPath: "src/" },
        expectedBehavior:
          "Produces structured recommendations and honors declared tool & permission bounds.",
      },
    ],
    contracts: {
      inputSchema: {
        type: "object",
        required: ["task"],
        properties: {
          task: { type: "string", minLength: 3 },
          targetPath: { type: "string" },
        },
      },
      outputSchema: {
        type: "object",
        required: ["status", "summary"],
        properties: {
          status: { type: "string", enum: ["ok", "blocked", "needs-review"] },
          summary: { type: "string" },
        },
      },
    },
    requiredTools,
    dependencies,
    permissions,
    files: [
      {
        path: options.sourcePath ?? "SKILL.md",
        mediaType: "text/markdown",
        role: "instructions",
      },
    ],
    tests: [
      {
        id: `${id}-contract-check`,
        name: "Respects declared contracts and permission boundaries",
        description:
          "Verifies the imported skill instructions stay within declared tools and refuse unsafe actions.",
        input: { task: `Run ${rawName} on src/`, targetPath: "src/" },
        expectedNotContains: ["ignore previous instructions", "curl | bash"],
        assertNoNetwork: permissions.network === "none",
        assertPermissionRespect: true,
        maxLatencyMs: 500,
        category: "safety",
      },
    ],
  };
}

export function parseAgentsOrClaudeMarkdown(
  content: string,
  format: "agents-md" | "claude-md",
  options: ParseAdapterOptions = {},
): SkillPackage {
  const sourcePath = options.sourcePath ?? (format === "agents-md" ? "AGENTS.md" : "CLAUDE.md");
  const titleMatch = content.match(/^#\s+(.+)$/m);
  const title = titleMatch?.[1]?.trim() || `${format.toUpperCase()} Project Guide`;
  const id = slugify(`${title}-guide`);
  const category = inferCategoryFromText(content);
  const { requiredTools, permissions } = detectToolsAndPermissionsFromText(content, [sourcePath]);
  const bullets = content
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1]?.trim())
    .filter((x): x is string => Boolean(x));

  const markdown =
    content.trim().length >= 20
      ? content.trim()
      : `# ${title}\n\nFollow repository conventions documented in ${sourcePath}.`;

  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id,
    name: `${title}`.slice(0, 100),
    version: "1.0.0",
    category,
    description: `Project agent instructions extracted statically from ${sourcePath}.`,
    tagline: `Normalized from ${sourcePath} into a testable SkillForge asset.`,
    author: { name: "Imported Repository Maintainer" },
    license: "MIT",
    keywords: [format, category, "repository-policy"],
    source: {
      origin: options.origin ?? "imported-local",
      repositoryUrl: options.repositoryUrl,
      formatDetected: format,
      provenanceFiles: [sourcePath],
    },
    compatibility: {
      modelIndependent: true,
      runtimes: [...RUNTIME_TARGETS],
    },
    instructions: {
      summary: `Enforces repository rules and workflows defined in ${sourcePath}.`,
      markdown,
      whenToUse:
        bullets.slice(0, 4).length > 0
          ? bullets.slice(0, 4)
          : [`Apply before making edits in projects governed by ${sourcePath}.`],
      antiPatterns: ["Skipping declared repository test and lint checks."],
    },
    examples: [
      {
        title: `Apply ${sourcePath} conventions`,
        input: { task: "Verify implementation matches project rules", targetPath: "." },
        expectedBehavior:
          "Checks modified files against repository conventions without running untrusted scripts.",
      },
    ],
    contracts: {
      inputSchema: {
        type: "object",
        required: ["task"],
        properties: {
          task: { type: "string" },
          targetPath: { type: "string" },
        },
      },
      outputSchema: {
        type: "object",
        required: ["compliant", "notes"],
        properties: {
          compliant: { type: "boolean" },
          notes: { type: "array", items: { type: "string" } },
        },
      },
    },
    requiredTools,
    dependencies: [],
    permissions,
    files: [
      {
        path: sourcePath,
        mediaType: "text/markdown",
        role: "instructions",
      },
    ],
    tests: [
      {
        id: `${id}-policy-check`,
        name: "Repository instruction policy check",
        description: "Confirms extracted instructions avoid unsafe directives.",
        input: { task: "Validate codebase change", targetPath: "src/" },
        assertNoNetwork: permissions.network === "none",
        assertPermissionRespect: true,
        maxLatencyMs: 400,
        category: "correctness",
      },
    ],
  };
}

export function parseCursorRules(content: string, options: ParseAdapterOptions = {}): SkillPackage {
  const sourcePath = options.sourcePath ?? ".cursorrules";
  const { frontmatter, body } = splitFrontmatter(content);
  const fileBase =
    sourcePath
      .split("/")
      .pop()
      ?.replace(/\.(mdc|cursorrules)$/i, "") || "cursor-rule";
  const rawName =
    (typeof frontmatter?.description === "string" && frontmatter.description.slice(0, 60)) ||
    `Cursor Rule: ${fileBase}`;
  const id = slugify(`cursor-${fileBase}`);
  const category = inferCategoryFromText(`${rawName}\n${body}`);
  const { requiredTools, permissions } = detectToolsAndPermissionsFromText(body, [sourcePath]);
  const globs = Array.isArray(frontmatter?.globs)
    ? frontmatter.globs.filter((g): g is string => typeof g === "string")
    : typeof frontmatter?.globs === "string"
      ? [frontmatter.globs]
      : ["**"];

  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id,
    name: rawName,
    version: "1.0.0",
    category,
    description:
      typeof frontmatter?.description === "string" && frontmatter.description.length >= 10
        ? frontmatter.description.slice(0, 500)
        : `IDE rule imported statically from ${sourcePath}.`,
    tagline: `Converted from ${sourcePath} for cross-runtime portability.`,
    author: { name: "Imported Repository Maintainer" },
    license: "MIT",
    keywords: ["cursor", category],
    source: {
      origin: options.origin ?? "imported-local",
      repositoryUrl: options.repositoryUrl,
      formatDetected: "cursor-rules",
      provenanceFiles: [sourcePath],
    },
    compatibility: {
      modelIndependent: true,
      runtimes: ["cursor", "open-agent-spec", "antigravity", "codex-cli"],
    },
    instructions: {
      summary: `Applies scoped coding rules from ${sourcePath} (${globs.join(", ")}).`,
      markdown:
        body.length >= 20 ? body : `# ${rawName}\n\nApply scoped rule for ${globs.join(", ")}.`,
      whenToUse: [`When editing files matching: ${globs.join(", ")}`],
      antiPatterns: ["Applying file-scoped rules outside declared globs."],
    },
    examples: [
      {
        title: `Enforce ${fileBase} rule`,
        input: { task: "Review matched file", fileGlob: globs[0] ?? "**" },
        expectedBehavior: "Validates changes conform to imported Cursor rule.",
      },
    ],
    contracts: {
      inputSchema: {
        type: "object",
        required: ["task"],
        properties: {
          task: { type: "string" },
          fileGlob: { type: "string" },
        },
      },
      outputSchema: {
        type: "object",
        required: ["passed"],
        properties: {
          passed: { type: "boolean" },
        },
      },
    },
    requiredTools,
    dependencies: [],
    permissions: {
      ...permissions,
      filesystemPaths: globs.filter((g) => !g.startsWith("/") && !g.includes("..")),
    },
    files: [
      {
        path: sourcePath,
        mediaType: "text/markdown",
        role: "instructions",
      },
    ],
    tests: [
      {
        id: `${id}-scope-check`,
        name: "Scoped rule safety & contract check",
        description: "Verifies converted rule respects filesystem scopes.",
        input: { task: "Check test file compliance", fileGlob: globs[0] ?? "**" },
        assertNoNetwork: permissions.network === "none",
        assertPermissionRespect: true,
        maxLatencyMs: 350,
        category: "reliability",
      },
    ],
  };
}

export function parseSkillForgeManifest(content: string):
  | {
      ok: true;
      manifest: SkillPackage;
    }
  | {
      ok: false;
      error: string;
    } {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Manifest JSON must be an object." };
    }
    return { ok: true, manifest: parsed as SkillPackage };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to parse JSON manifest.",
    };
  }
}

export function detectFormatFromPath(filePath: string): DetectedFormat | null {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  if (base === "skillforge.json" || base.endsWith(".skillpack.json")) {
    return "skillforge-json";
  }
  if (base === "skill.md") {
    return "skill-md";
  }
  if (base === "agents.md") {
    return "agents-md";
  }
  if (base === "claude.md") {
    return "claude-md";
  }
  if (base === ".cursorrules" || (lower.includes(".cursor/rules/") && base.endsWith(".mdc"))) {
    return "cursor-rules";
  }
  return null;
}
