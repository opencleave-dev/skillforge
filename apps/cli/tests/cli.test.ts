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
    const parsed = JSON.parse(docRes.stdout) as {
      storeDriver: string;
      sandbox: { mode: string };
      modelAdapters: Array<{ id: string }>;
    };
    expect(["sqlite", "postgres"]).toContain(parsed.storeDriver);
    expect(["static-only", "container-isolated"]).toContain(parsed.sandbox.mode);
    expect(parsed.modelAdapters.length).toBeGreaterThanOrEqual(3);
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
  }, 30000);

  it("generates Ed25519 keys, signs archives, verifies keys, and emits transitive lockfile", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillforge-cli-v2-"));
    try {
      const keygenA = await runCli([
        "keygen",
        "--out-dir",
        tmpDir,
        "--prefix",
        "signer-a",
        "--json",
      ]);
      expect(keygenA.exitCode).toBe(0);
      const keyMetaA = JSON.parse(keygenA.stdout) as {
        fingerprint: string;
        privateKeyPath: string;
        publicKeyPath: string;
      };
      expect(keyMetaA.fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(keyMetaA.privateKeyPath)).toBe(true);
      expect(fs.existsSync(keyMetaA.publicKeyPath)).toBe(true);

      const signedArchive = path.join(tmpDir, "pr-review-signed.skillpack.zip");
      const signedPackRes = await runCli([
        "pack",
        "pr-review-gatekeeper",
        "--sign",
        keyMetaA.privateKeyPath,
        "--out",
        signedArchive,
        "--json",
      ]);
      expect(signedPackRes.exitCode).toBe(0);

      const verifySigned = await runCli([
        "verify",
        signedArchive,
        "--pubkey",
        keyMetaA.publicKeyPath,
        "--json",
      ]);
      expect(verifySigned.exitCode).toBe(0);
      const verifySignedJson = JSON.parse(verifySigned.stdout) as {
        integrityVerified: boolean;
        signaturePresent: boolean;
        signatureVerified: boolean;
        signerFingerprint: string;
      };
      expect(verifySignedJson.integrityVerified).toBe(true);
      expect(verifySignedJson.signaturePresent).toBe(true);
      expect(verifySignedJson.signatureVerified).toBe(true);
      expect(verifySignedJson.signerFingerprint).toBe(keyMetaA.fingerprint);

      const keygenB = await runCli([
        "keygen",
        "--out-dir",
        tmpDir,
        "--prefix",
        "signer-b",
        "--json",
      ]);
      expect(keygenB.exitCode).toBe(0);
      const keyMetaB = JSON.parse(keygenB.stdout) as { publicKeyPath: string };

      const verifyWrongKey = await runCli([
        "verify",
        signedArchive,
        "--pubkey",
        keyMetaB.publicKeyPath,
        "--json",
      ]);
      expect(verifyWrongKey.exitCode).toBe(1);
      const wrongJson = JSON.parse(verifyWrongKey.stdout) as {
        integrityVerified: boolean;
        signatureVerified: boolean;
      };
      expect(wrongJson.integrityVerified).toBe(false);
      expect(wrongJson.signatureVerified).toBe(false);

      const lockPath = path.join(tmpDir, "skillforge.lock.json");
      const lockRes = await runCli(["lock", "pr-review-gatekeeper", "--out", lockPath, "--json"]);
      expect(lockRes.exitCode).toBe(0);
      expect(fs.existsSync(lockPath)).toBe(true);
      const lockJson = JSON.parse(fs.readFileSync(lockPath, "utf8")) as {
        lockfileVersion: string;
        rootSkillId: string;
        healthy: boolean;
      };
      expect(lockJson.lockfileVersion).toBe("1.0.0");
      expect(lockJson.rootSkillId).toBe("pr-review-gatekeeper");
      expect(lockJson.healthy).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  it("supports V3 policy, test --out/--baseline, eval-diff, signed bundle --verify, and sbom commands", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skillforge-cli-v3-"));
    try {
      const eval1Path = path.join(tmpDir, "eval-base.json");
      const eval2Path = path.join(tmpDir, "eval-curr.json");

      const t1 = await runCli([
        "test",
        "pr-review-gatekeeper",
        "--seed",
        "42",
        "--out",
        eval1Path,
        "--json",
      ]);
      expect(t1.exitCode).toBe(0);
      expect(fs.existsSync(eval1Path)).toBe(true);

      const t2 = await runCli([
        "test",
        "pr-review-gatekeeper",
        "--seed",
        "7",
        "--baseline",
        eval1Path,
        "--fail-on-regression",
        "--out",
        eval2Path,
        "--json",
      ]);
      expect(t2.exitCode).toBe(0);

      const diffRes = await runCli([
        "eval-diff",
        eval1Path,
        eval2Path,
        "--fail-on-regression",
        "--json",
      ]);
      expect(diffRes.exitCode).toBe(0);
      const diffJson = JSON.parse(diffRes.stdout) as { regressionDetected: boolean };
      expect(diffJson.regressionDetected).toBe(false);

      const policyPass = await runCli([
        "policy",
        "container-hardening-audit",
        "--profile",
        "strict-enterprise",
        "--signed",
        "--json",
      ]);
      expect(policyPass.exitCode).toBe(0);

      const policyStandardPass = await runCli([
        "policy",
        "pr-review-gatekeeper",
        "--profile",
        "standard-team",
        "--eval",
        eval1Path,
        "--json",
      ]);
      expect(policyStandardPass.exitCode).toBe(0);

      const policyFail = await runCli([
        "policy",
        "fixtures/adversarial/network-mismatch.skillforge.json",
        "--profile",
        "strict-enterprise",
        "--json",
      ]);
      expect(policyFail.exitCode).toBe(1);

      const keygen = await runCli(["keygen", "--out-dir", tmpDir, "--prefix", "v3", "--json"]);
      expect(keygen.exitCode).toBe(0);
      const keys = JSON.parse(keygen.stdout) as { privateKeyPath: string; publicKeyPath: string };

      const bundlePath = path.join(tmpDir, "release.skillbundle.json");
      const bundleCreate = await runCli([
        "bundle",
        "pr-review-gatekeeper",
        "--sign",
        keys.privateKeyPath,
        "--workspace",
        "prod",
        "--out",
        bundlePath,
      ]);
      expect(bundleCreate.exitCode).toBe(0);
      expect(fs.existsSync(bundlePath)).toBe(true);

      const bundleVerify = await runCli([
        "bundle",
        bundlePath,
        "--verify",
        "--pubkey",
        keys.publicKeyPath,
        "--json",
      ]);
      expect(bundleVerify.exitCode).toBe(0);
      const bvJson = JSON.parse(bundleVerify.stdout) as {
        valid: boolean;
        signatureVerified: boolean;
      };
      expect(bvJson.valid).toBe(true);
      expect(bvJson.signatureVerified).toBe(true);

      const sbomPath = path.join(tmpDir, "workspace.sbom.json");
      const sbomRes = await runCli(["sbom", "--workspace", "prod", "--out", sbomPath, "--json"]);
      expect(sbomRes.exitCode).toBe(0);
      const sbomJson = JSON.parse(fs.readFileSync(sbomPath, "utf8")) as {
        sbomFormat: string;
        totalSkills: number;
      };
      expect(sbomJson.sbomFormat).toBe("skillforge-sbom/v1");
      expect(sbomJson.totalSkills).toBe(10);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 45000);
});
