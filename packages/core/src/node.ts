import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { SandboxStatus, SkillPackage, VirtualRepoFile } from "./types.js";
import {
  buildContainerRunPlan,
  createStaticOnlyStatus,
  DEFAULT_SANDBOX_POLICY,
} from "./sandbox/sandbox.js";

const execFileAsync = promisify(execFile);

const MAX_REPO_FILES = 250;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 256 * 1024;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  ".pnpm-store",
  "data",
]);

function isLikelyTextFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (
    lower.endsWith("dockerfile") ||
    lower.endsWith(".cursorrules") ||
    lower.endsWith("makefile")
  ) {
    return true;
  }
  return /\.(md|mdx|mdc|json|ya?ml|ts|tsx|js|jsx|mjs|cjs|sh|ps1|py|toml|txt|sql|env\.example)$/.test(
    lower,
  );
}

/**
 * Safely reads a local directory snapshot without following symlink escapes
 * and without executing any script files.
 */
export function readSafeLocalDirectory(rootDir: string): VirtualRepoFile[] {
  const resolvedRoot = fs.realpathSync(rootDir);
  const statRoot = fs.lstatSync(resolvedRoot);
  if (!statRoot.isDirectory()) {
    throw new Error(`Import path '${rootDir}' is not a directory.`);
  }

  const collected: VirtualRepoFile[] = [];
  let totalBytes = 0;

  function walk(currentDir: string): void {
    if (collected.length >= MAX_REPO_FILES || totalBytes >= MAX_TOTAL_BYTES) {
      return;
    }
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (collected.length >= MAX_REPO_FILES || totalBytes >= MAX_TOTAL_BYTES) {
        break;
      }
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const lstat = fs.lstatSync(fullPath);

      // Security: never follow symlinks that could escape the directory root
      if (lstat.isSymbolicLink()) {
        continue;
      }

      const relPosix = path.relative(resolvedRoot, fullPath).replace(/\\/g, "/");
      if (relPosix.startsWith("..") || path.isAbsolute(relPosix)) {
        continue;
      }

      if (lstat.isDirectory()) {
        walk(fullPath);
      } else if (lstat.isFile()) {
        if (!isLikelyTextFile(entry.name) || lstat.size > MAX_SINGLE_FILE_BYTES) {
          continue;
        }
        if (totalBytes + lstat.size > MAX_TOTAL_BYTES) {
          continue;
        }
        const content = fs.readFileSync(fullPath, "utf8");
        totalBytes += lstat.size;
        collected.push({
          path: relPosix,
          content,
          sizeBytes: lstat.size,
        });
      }
    }
  }

  walk(resolvedRoot);
  return collected;
}

/**
 * Probes host container runtimes (Docker or Podman) cleanly without shell invocation.
 * When neither is present, returns an explicit static-only mode status.
 */
export async function detectContainerRuntime(
  modeOverride: string = process.env.SKILLFORGE_SANDBOX_MODE ?? "auto",
): Promise<SandboxStatus> {
  if (modeOverride === "static-only") {
    return createStaticOnlyStatus(
      "SKILLFORGE_SANDBOX_MODE=static-only enforced; host execution disabled.",
    );
  }

  for (const runtime of ["docker", "podman"] as const) {
    try {
      await execFileAsync(runtime, ["--version"], { timeout: 2500 });
      return {
        available: true,
        runtime,
        mode: "container-isolated",
        reason: `Isolated ${runtime} runtime detected; executable checks run with --network=none, --read-only, and --cap-drop=ALL.`,
        policy: { ...DEFAULT_SANDBOX_POLICY },
      };
    } catch {
      // Probe next runtime
    }
  }

  return createStaticOnlyStatus(
    "No Docker or Podman container runtime detected on host. Running in static-only mode; untrusted scripts are never executed on host.",
  );
}

/**
 * Executes an isolated check command inside Docker/Podman ONLY if an isolated runtime
 * is verified available. Never falls back to executing untrusted code on the host.
 */
export async function runInContainerSandbox(options: {
  skill: SkillPackage;
  workspaceDir: string;
  image?: string;
  command: string[];
  timeoutMs?: number;
}): Promise<{
  executed: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  status: SandboxStatus;
}> {
  const status = await detectContainerRuntime();
  if (!status.available || !status.runtime) {
    return {
      executed: false,
      exitCode: null,
      stdout: "",
      stderr: status.reason,
      status,
    };
  }

  const plan = buildContainerRunPlan({
    runtime: status.runtime,
    image: options.image ?? "node:22-alpine",
    workspaceDir: options.workspaceDir,
    command: options.command,
    skill: options.skill,
  });

  try {
    const result = await execFileAsync(plan.executable, plan.args, {
      timeout: options.timeoutMs ?? 15000,
      maxBuffer: 512 * 1024,
    });
    return {
      executed: true,
      exitCode: 0,
      stdout: result.stdout,
      stderr: result.stderr,
      status,
    };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      executed: true,
      exitCode: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "Container sandbox execution failed.",
      status,
    };
  }
}
