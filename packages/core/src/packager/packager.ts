import JSZip from "jszip";
import type {
  ExportTarget,
  PackageSignature,
  SkillDiffLine,
  SkillDiffReport,
  SkillPackage,
  ValidationResult,
} from "../types.js";
import { isSafeRelativePath, validateSkillPackage } from "../schema/validator.js";
import { signChecksumsPayload, verifyChecksumsSignature } from "./signing.js";

export const MAX_ARCHIVE_ENTRIES = 200;
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;

async function sha256Hex(content: string | Uint8Array): Promise<string> {
  const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function renderSkillMarkdown(pkg: SkillPackage): string {
  const frontmatter = [
    "---",
    `id: ${pkg.id}`,
    `name: "${pkg.name.replace(/"/g, '\\"')}"`,
    `version: ${pkg.version}`,
    `category: ${pkg.category}`,
    `license: ${pkg.license}`,
    `description: "${pkg.description.replace(/"/g, '\\"')}"`,
    `modelIndependent: ${pkg.compatibility.modelIndependent}`,
    `runtimes: [${pkg.compatibility.runtimes.join(", ")}]`,
    "---",
  ].join("\n");

  const toolsSection =
    pkg.requiredTools.length > 0
      ? pkg.requiredTools
          .map((t) => `- \`${t.name}\` (${t.required ? "required" : "optional"}): ${t.purpose}`)
          .join("\n")
      : "- None required (pure reasoning)";

  const depsSection =
    pkg.dependencies.length > 0
      ? pkg.dependencies
          .map((d) => `- \`${d.skillId}\` (${d.versionRange})${d.optional ? " [optional]" : ""}`)
          .join("\n")
      : "- None";

  const whenSection = pkg.instructions.whenToUse.map((w) => `- ${w}`).join("\n");
  const antiSection = pkg.instructions.antiPatterns.map((a) => `- ${a}`).join("\n");

  return [
    frontmatter,
    "",
    `# ${pkg.name} (\`${pkg.id}@${pkg.version}\`)`,
    "",
    pkg.instructions.summary,
    "",
    "## When to Use",
    whenSection || "- Apply when task matches skill description.",
    "",
    "## Anti-Patterns",
    antiSection || "- Do not exceed declared permissions.",
    "",
    "## Required Tools",
    toolsSection,
    "",
    "## Skill Dependencies",
    depsSection,
    "",
    "## Permissions",
    `- Filesystem: \`${pkg.permissions.filesystem}\` (${pkg.permissions.filesystemPaths.join(", ") || "none"})`,
    `- Network: \`${pkg.permissions.network}\` (${pkg.permissions.networkHosts.join(", ") || "none"})`,
    `- Subprocess: \`${pkg.permissions.subprocess}\` (${pkg.permissions.subprocessAllowlist.join(", ") || "none"})`,
    `- Declared Risk Class: \`${pkg.permissions.riskClass}\``,
    "",
    "## Instructions",
    pkg.instructions.markdown,
    "",
  ].join("\n");
}

export function exportSkillForTarget(
  pkg: SkillPackage,
  target: ExportTarget,
): { filename: string; mediaType: string; content: string } {
  switch (target) {
    case "skillforge":
      return {
        filename: `${pkg.id}-${pkg.version}.skillpack.json`,
        mediaType: "application/json",
        content: JSON.stringify(pkg, null, 2),
      };
    case "skill-md":
      return {
        filename: "SKILL.md",
        mediaType: "text/markdown",
        content: renderSkillMarkdown(pkg),
      };
    case "agents-md":
      return {
        filename: "AGENTS.md",
        mediaType: "text/markdown",
        content: [
          `<!-- Exported from SkillForge ${pkg.id}@${pkg.version} -->`,
          `## Skill: ${pkg.name} (\`${pkg.id}\` v${pkg.version})`,
          "",
          pkg.instructions.summary,
          "",
          "### Scope & Guardrails",
          ...pkg.instructions.whenToUse.map((w) => `- Use when: ${w}`),
          ...pkg.instructions.antiPatterns.map((a) => `- Avoid: ${a}`),
          "",
          "### Procedure",
          pkg.instructions.markdown,
          "",
        ].join("\n"),
      };
    case "cursor":
      return {
        filename: `${pkg.id}.mdc`,
        mediaType: "text/markdown",
        content: [
          "---",
          `description: ${pkg.description}`,
          `globs: ${JSON.stringify(pkg.permissions.filesystemPaths.length > 0 ? pkg.permissions.filesystemPaths : ["**/*"])}`,
          "alwaysApply: false",
          "---",
          "",
          pkg.instructions.markdown,
          "",
        ].join("\n"),
      };
    case "mcp":
      return {
        filename: `${pkg.id}.mcp.json`,
        mediaType: "application/json",
        content: JSON.stringify(
          {
            protocol: "mcp-prompt-bundle/1.0",
            name: pkg.id,
            version: pkg.version,
            title: pkg.name,
            description: pkg.description,
            inputSchema: pkg.contracts.inputSchema,
            outputSchema: pkg.contracts.outputSchema,
            requiredCapabilities: pkg.requiredTools.map((t) => t.name),
            permissions: pkg.permissions,
            promptTemplate: pkg.instructions.markdown,
          },
          null,
          2,
        ),
      };
  }
}

export interface PackedSkillBundle {
  packageFilename: string;
  manifest: SkillPackage;
  files: Record<string, string>;
  checksums: Record<string, string>;
  signature?: PackageSignature;
  archiveBase64: string;
  archiveBytes: Uint8Array;
}

/**
 * Packages a validated skill into a deterministic, checksummed (and optionally Ed25519-signed)
 * ZIP archive and canonical manifest.
 */
export async function packSkillPackage(
  pkg: SkillPackage,
  options: {
    existingSkillVersions?: Record<string, string>;
    signingKey?: { privateKeyPem: string; publicKeyPem?: string };
  } = {},
): Promise<PackedSkillBundle> {
  const validation = validateSkillPackage(pkg, {
    existingSkillVersions: options.existingSkillVersions,
    strictTestsRequired: true,
  });
  if (!validation.valid) {
    const first = validation.errors[0];
    throw new Error(
      `Cannot pack invalid skill '${pkg.id}': ${first ? `${first.code} - ${first.message}` : "validation failed"}`,
    );
  }

  const canonicalManifest: SkillPackage = {
    ...pkg,
    files: [
      { path: "skillforge.json", mediaType: "application/json", role: "manifest" },
      { path: "SKILL.md", mediaType: "text/markdown", role: "instructions" },
      { path: "schemas/input.schema.json", mediaType: "application/json", role: "schema" },
      { path: "schemas/output.schema.json", mediaType: "application/json", role: "schema" },
      { path: "tests/eval-cases.json", mediaType: "application/json", role: "test" },
    ],
  };

  const files: Record<string, string> = {
    "SKILL.md": renderSkillMarkdown(canonicalManifest),
    "schemas/input.schema.json": JSON.stringify(canonicalManifest.contracts.inputSchema, null, 2),
    "schemas/output.schema.json": JSON.stringify(canonicalManifest.contracts.outputSchema, null, 2),
    "tests/eval-cases.json": JSON.stringify(canonicalManifest.tests, null, 2),
  };

  const preHashes: Record<string, string> = {};
  for (const [path, content] of Object.entries(files)) {
    preHashes[path] = await sha256Hex(content);
  }

  canonicalManifest.files = canonicalManifest.files?.map((f) => ({
    ...f,
    sha256: preHashes[f.path],
  }));

  const manifestJson = JSON.stringify(canonicalManifest, null, 2);
  files["skillforge.json"] = manifestJson;
  preHashes["skillforge.json"] = await sha256Hex(manifestJson);

  const checksumLines = Object.keys(preHashes)
    .sort()
    .map((path) => `${preHashes[path]}  ${path}`)
    .join("\n");
  files["CHECKSUMS.sha256"] = `${checksumLines}\n`;

  let signature: PackageSignature | undefined;
  if (options.signingKey?.privateKeyPem) {
    signature = await signChecksumsPayload(
      files["CHECKSUMS.sha256"],
      options.signingKey.privateKeyPem,
      options.signingKey.publicKeyPem,
    );
    files["SIGNATURE.ed25519.json"] = JSON.stringify(signature, null, 2);
  }

  const zip = new JSZip();
  const fixedDate = new Date("2026-01-01T00:00:00.000Z");
  for (const [path, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    zip.file(path, content, { date: fixedDate });
  }

  const archiveBytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  let binary = "";
  for (let i = 0; i < archiveBytes.length; i++) {
    binary += String.fromCharCode(archiveBytes[i]!);
  }
  const archiveBase64 = btoa(binary);

  return {
    packageFilename: `${pkg.id}-${pkg.version}.skillpack.zip`,
    manifest: canonicalManifest,
    files,
    checksums: preHashes,
    signature,
    archiveBase64,
    archiveBytes,
  };
}

export interface UnpackVerifyResult {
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

export async function verifyAndUnpackSkillArchive(
  archiveBytes: Uint8Array,
  options: {
    existingSkillVersions?: Record<string, string>;
    expectedPublicKeyPem?: string;
  } = {},
): Promise<UnpackVerifyResult> {
  const zip = await JSZip.loadAsync(archiveBytes);
  const entryList = Object.entries(zip.files);
  if (entryList.length > MAX_ARCHIVE_ENTRIES) {
    throw new Error(
      `Archive rejected: contains ${entryList.length} entries, exceeding maximum of ${MAX_ARCHIVE_ENTRIES}.`,
    );
  }

  const checksumErrors: string[] = [];
  const extractedFiles = new Map<string, string>();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalUncompressedBytes = 0;

  for (const [entryPath, zipEntry] of entryList) {
    const rawOriginalName = (zipEntry as unknown as { unsafeOriginalName?: string })
      .unsafeOriginalName;
    if (rawOriginalName) {
      const rawCheck = isSafeRelativePath(rawOriginalName.replace(/\\/g, "/"), {
        allowGlob: false,
      });
      if (!rawCheck.safe) {
        throw new Error(
          `Archive rejected due to unsafe entry path '${rawOriginalName}': ${rawCheck.reason}`,
        );
      }
    }
    if (zipEntry.dir) continue;
    const normalized = entryPath.replace(/\\/g, "/");
    const safe = isSafeRelativePath(normalized, { allowGlob: false });
    if (!safe.safe) {
      throw new Error(`Archive rejected due to unsafe entry path '${entryPath}': ${safe.reason}`);
    }
    const rawBytes = await zipEntry.async("uint8array");
    totalUncompressedBytes += rawBytes.byteLength;
    if (totalUncompressedBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Archive rejected: uncompressed size exceeds ${MAX_ARCHIVE_UNCOMPRESSED_BYTES} byte limit.`,
      );
    }
    extractedFiles.set(normalized, decoder.decode(rawBytes));
  }

  const manifestRaw = extractedFiles.get("skillforge.json");
  if (!manifestRaw) {
    throw new Error("SkillForge package archive is missing 'skillforge.json'.");
  }

  const manifest = JSON.parse(manifestRaw) as SkillPackage;

  const checksumFile = extractedFiles.get("CHECKSUMS.sha256");
  if (!checksumFile) {
    checksumErrors.push("Missing CHECKSUMS.sha256 integrity manifest.");
  } else {
    const lines = checksumFile
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      const match = line.match(/^([a-f0-9]{64})\s+(.+)$/);
      if (!match) {
        checksumErrors.push(`Malformed checksum line: '${line}'.`);
        continue;
      }
      const [, expectedHash, filePath] = match;
      const fileContent = extractedFiles.get(filePath!);
      if (fileContent === undefined) {
        checksumErrors.push(`Missing checksummed file '${filePath}'.`);
        continue;
      }
      const actualHash = await sha256Hex(fileContent);
      if (actualHash !== expectedHash) {
        checksumErrors.push(
          `SHA-256 mismatch for '${filePath}': expected ${expectedHash}, got ${actualHash}.`,
        );
      }
    }
  }

  const validation = validateSkillPackage(manifest, {
    existingSkillVersions: options.existingSkillVersions,
    strictTestsRequired: false,
  });

  let signaturePresent = false;
  let signatureVerified = false;
  let signerFingerprint: string | undefined;
  const signatureErrors: string[] = [];

  const sigRaw = extractedFiles.get("SIGNATURE.ed25519.json");
  if (sigRaw) {
    signaturePresent = true;
    try {
      const sigObj = JSON.parse(sigRaw) as PackageSignature;
      const sigCheck = await verifyChecksumsSignature(
        checksumFile ?? "",
        sigObj,
        options.expectedPublicKeyPem,
      );
      signatureVerified = sigCheck.valid;
      signerFingerprint = sigCheck.fingerprint || undefined;
      signatureErrors.push(...sigCheck.errors);
    } catch (err) {
      signatureErrors.push(
        err instanceof Error ? err.message : "Malformed SIGNATURE.ed25519.json.",
      );
    }
  } else if (options.expectedPublicKeyPem) {
    signatureErrors.push("Expected a signed archive, but SIGNATURE.ed25519.json was missing.");
  }

  const sigOk = signaturePresent ? signatureVerified : !options.expectedPublicKeyPem;

  return {
    skill: {
      ...manifest,
      source: {
        origin: "imported-package",
        repositoryUrl: manifest.source?.repositoryUrl,
        formatDetected: "skillforge-json",
        provenanceFiles: Array.from(extractedFiles.keys()).sort(),
      },
    },
    integrityVerified: checksumErrors.length === 0 && validation.valid && sigOk,
    checksumErrors,
    signaturePresent,
    signatureVerified,
    signerFingerprint,
    signatureErrors,
    validation,
    filesFound: Array.from(extractedFiles.keys()).sort(),
  };
}

export function diffSkillPackages(fromPkg: SkillPackage, toPkg: SkillPackage): SkillDiffReport {
  const metadataChanges: SkillDiffReport["metadataChanges"] = [];
  const compareField = (field: string, a: unknown, b: unknown) => {
    const sa = JSON.stringify(a);
    const sb = JSON.stringify(b);
    if (sa !== sb) {
      metadataChanges.push({ field, before: sa, after: sb });
    }
  };

  compareField("version", fromPkg.version, toPkg.version);
  compareField("name", fromPkg.name, toPkg.name);
  compareField("category", fromPkg.category, toPkg.category);
  compareField("description", fromPkg.description, toPkg.description);
  compareField("permissions", fromPkg.permissions, toPkg.permissions);
  compareField("requiredTools", fromPkg.requiredTools, toPkg.requiredTools);
  compareField("dependencies", fromPkg.dependencies, toPkg.dependencies);
  compareField("contracts", fromPkg.contracts, toPkg.contracts);
  compareField("tests.length", fromPkg.tests.length, toPkg.tests.length);

  // LCS line diff on instructions.markdown
  const aLines = fromPkg.instructions.markdown.split(/\r?\n/);
  const bLines = toPkg.instructions.markdown.split(/\r?\n/);
  const m = aLines.length;
  const n = bLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (aLines[i] === bLines[j]) {
        dp[i]![j] = 1 + (dp[i + 1]?.[j + 1] ?? 0);
      } else {
        dp[i]![j] = Math.max(dp[i + 1]?.[j] ?? 0, dp[i]?.[j + 1] ?? 0);
      }
    }
  }

  const instructionDiff: SkillDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aLines[i] === bLines[j]) {
      instructionDiff.push({ type: "unchanged", line: aLines[i]! });
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      instructionDiff.push({ type: "removed", line: aLines[i]! });
      i++;
    } else {
      instructionDiff.push({ type: "added", line: bLines[j]! });
      j++;
    }
  }
  while (i < m) {
    instructionDiff.push({ type: "removed", line: aLines[i++]! });
  }
  while (j < n) {
    instructionDiff.push({ type: "added", line: bLines[j++]! });
  }

  return {
    fromVersion: fromPkg.version,
    toVersion: toPkg.version,
    metadataChanges,
    instructionDiff,
  };
}
