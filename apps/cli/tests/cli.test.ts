import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const cliBin = path.join(repoRoot, "apps/cli/dist/bin.js");

async function runCli(args: string[]): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  try {
    const res = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: repoRoot,
      timeout: 15000,
    });
    return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

describe("@skillforge/cli commands", () => {
  it("prints help and reports doctor sandbox mode", async () => {
    const helpRes = await runCli(["--help"]);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("validate");
    expect(helpRes.stdout).toContain("inspect");
    expect(helpRes.stdout).toContain("test");
    expect(helpRes.stdout).toContain("pack");
    expect(helpRes.stdout).toContain("export");
    expect(helpRes.stdout).toContain("diff");

    const docRes = await runCli(["doctor", "--json"]);
    expect(docRes.exitCode).toBe(0);
    const parsed = JSON.parse(docRes.stdout) as { sandbox: { mode: string } };
    expect(["static-only", "container-isolated"]).toContain(parsed.sandbox.mode);
  });

  it("validates good skills (exit 0) and rejects adversarial manifests (exit 1)", async () => {
    const okRes = await runCli(["validate", "fixtures/sample-repo/SKILL.md", "--json"]);
    expect(okRes.exitCode).toBe(0);
    const okJson = JSON.parse(okRes.stdout) as { valid: boolean; skillId: string };
    expect(okJson.valid).toBe(true);
    expect(okJson.skillId).toBe("api-idempotency-guard");

    const badRes = await runCli([
      "validate",
      "fixtures/adversarial/path-traversal.skillforge.json",
      "--json",
    ]);
    expect(badRes.exitCode).toBe(1);
    const badJson = JSON.parse(badRes.stdout) as { valid: boolean };
    expect(badJson.valid).toBe(false);
  });

  it("inspects, tests, packs, verifies packed archive, and exports targets", async () => {
    const inspectRes = await runCli(["inspect", "pr-review-gatekeeper", "--json"]);
    expect(inspectRes.exitCode).toBe(0);
    const inspected = JSON.parse(inspectRes.stdout) as { id: string; version: string };
    expect(inspected.id).toBe("pr-review-gatekeeper");

    const testRes = await runCli(["test", "pr-review-gatekeeper", "--json"]);
    expect(testRes.exitCode).toBe(0);
    const testJson = JSON.parse(testRes.stdout) as {
      report: { metrics: { passRate: number } };
    };
    expect(testJson.report.metrics.passRate).toBe(100);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillforge-cli-"));
    try {
      const archivePath = path.join(tmpDir, "pr-review.skillpack.zip");
      const packRes = await runCli([
        "pack",
        "pr-review-gatekeeper",
        "--out",
        archivePath,
        "--json",
      ]);
      expect(packRes.exitCode).toBe(0);
      expect(fs.existsSync(archivePath)).toBe(true);

      const verifyPacked = await runCli(["validate", archivePath, "--json"]);
      expect(verifyPacked.exitCode).toBe(0);
      const verifyJson = JSON.parse(verifyPacked.stdout) as {
        valid: boolean;
        integrityVerified: boolean;
      };
      expect(verifyJson.valid).toBe(true);
      expect(verifyJson.integrityVerified).toBe(true);

      const exportRes = await runCli([
        "export",
        "pr-review-gatekeeper",
        "--target",
        "cursor",
        "--out",
        tmpDir,
        "--json",
      ]);
      expect(exportRes.exitCode).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "pr-review-gatekeeper.mdc"))).toBe(true);

      const diffRes = await runCli([
        "diff",
        "pr-review-gatekeeper",
        "fixtures/sample-repo/SKILL.md",
        "--json",
      ]);
      expect(diffRes.exitCode).toBe(0);
      const diffJson = JSON.parse(diffRes.stdout) as { metadataChanges: unknown[] };
      expect(diffJson.metadataChanges.length).toBeGreaterThan(0);

      const graphRes = await runCli([
        "graph",
        "fixtures/adversarial/dependency-cycle.json",
        "--json",
      ]);
      expect(graphRes.exitCode).toBe(1);
      const graphJson = JSON.parse(graphRes.stdout) as { cycles: string[][] };
      expect(graphJson.cycles.length).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
