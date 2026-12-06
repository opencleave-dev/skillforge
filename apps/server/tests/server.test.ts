import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SqliteSkillStore } from "@skillforge/db";
import { EvaluationWorkerClient } from "@skillforge/worker";
import { createApp } from "../src/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function createTestServer(customFetch?: typeof fetch) {
  const store = new SqliteSkillStore(":memory:");
  store.seedIfEmpty();
  const app = createApp({
    store,
    workerClient: new EvaluationWorkerClient({ timeoutMs: 10000 }),
    allowedImportRoot: repoRoot,
    sampleRepoDir: path.join(repoRoot, "fixtures/sample-repo"),
    fetchImpl: customFetch,
  });
  return { app, store };
}

describe("@skillforge/server full API & acceptance flow", () => {
  it("completes the end-to-end sample import -> edit -> validate -> evaluate -> graph -> pack -> verify roundtrip", async () => {
    const { app, store } = createTestServer();

    // 1. Health & Schema
    const healthRes = await app.request("/api/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toBe("DENY");
    const health = (await healthRes.json()) as {
      ok: boolean;
      sandbox: { mode: string };
    };
    expect(health.ok).toBe(true);
    expect(["static-only", "container-isolated"]).toContain(health.sandbox.mode);

    const probesRes = await app.request("/api/fixtures/adversarial");
    expect(probesRes.status).toBe(200);
    const probesJson = (await probesRes.json()) as { probes: Array<{ id: string }> };
    expect(probesJson.probes.length).toBeGreaterThanOrEqual(4);

    const schemaRes = await app.request("/api/schema");
    expect(schemaRes.status).toBe(200);

    // 2. Import bundled sample-repo fixture
    const sampleRes = await app.request("/api/import/sample", { method: "POST" });
    expect(sampleRes.status).toBe(200);
    const sampleData = (await sampleRes.json()) as {
      report: {
        executionPerformed: boolean;
        proposedSkills: Array<Record<string, unknown>>;
      };
    };
    expect(sampleData.report.executionPerformed).toBe(false);
    expect(sampleData.report.proposedSkills.length).toBeGreaterThanOrEqual(3);

    const candidate =
      sampleData.report.proposedSkills.find((s) => s.id === "api-idempotency-guard") ??
      sampleData.report.proposedSkills[0]!;
    const skillId = String(candidate.id);
    const initialVersion = String(candidate.version);

    // 3. Save proposed skill
    const createRes = await app.request("/api/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        manifest: candidate,
        changelog: "Imported from sample-repo",
      }),
    });
    expect(createRes.status).toBe(201);

    // 4. Edit and bump version, then check diff
    const updatedManifest = {
      ...candidate,
      version: "1.2.0",
      instructions: {
        ...(candidate.instructions as Record<string, unknown>),
        markdown: `${String((candidate.instructions as { markdown: string }).markdown)}\n- Verified idempotency headers in middleware.`,
      },
    };
    const updateRes = await app.request(`/api/skills/${skillId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        manifest: updatedManifest,
        changelog: "Added middleware verification step",
      }),
    });
    expect(updateRes.status).toBe(200);

    const diffRes = await app.request(
      `/api/skills/${skillId}/diff?from=${encodeURIComponent(initialVersion)}&to=1.2.0`,
    );
    expect(diffRes.status).toBe(200);
    const diffData = (await diffRes.json()) as {
      diff: { instructionDiff: Array<{ type: string }> };
    };
    expect(diffData.diff.instructionDiff.some((l) => l.type === "added")).toBe(true);

    // 5. Evaluate inside isolated worker
    const evalRes = await app.request(`/api/skills/${skillId}/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ benchmarkId: "core-skill-quality", seed: 42 }),
    });
    expect(evalRes.status).toBe(200);
    const evalData = (await evalRes.json()) as {
      workerPid: number;
      report: { metrics: { compositeScore: number } };
    };
    expect(evalData.workerPid).not.toBe(process.pid);
    expect(evalData.report.metrics.compositeScore).toBeGreaterThan(70);

    // 6. Inspect dependency graph
    const graphRes = await app.request("/api/graph");
    expect(graphRes.status).toBe(200);
    const graphData = (await graphRes.json()) as {
      graph: { nodes: Array<{ skillId?: string }> };
    };
    expect(graphData.graph.nodes.some((n) => n.skillId === skillId)).toBe(true);

    // 7. Pack and re-import verify
    const packRes = await app.request(`/api/skills/${skillId}/pack`, {
      method: "POST",
    });
    expect(packRes.status).toBe(200);
    const packData = (await packRes.json()) as {
      packageFilename: string;
      archiveBase64: string;
    };
    expect(packData.packageFilename).toContain(skillId);

    const verifyRes = await app.request("/api/packages/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archiveBase64: packData.archiveBase64 }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyData = (await verifyRes.json()) as {
      verifyResult: {
        integrityVerified: boolean;
        skill: { id: string; version: string };
      };
    };
    expect(verifyData.verifyResult.integrityVerified).toBe(true);
    expect(verifyData.verifyResult.skill.id).toBe(skillId);
    expect(verifyData.verifyResult.skill.version).toBe("1.2.0");

    store.close();
  });

  it("blocks SSRF GitHub hosts, path escapes on local import, and imports mocked GitHub public repo safely", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/acme/demo-skills") {
        return new Response(JSON.stringify({ default_branch: "main", private: false }), {
          status: 200,
        });
      }
      if (url.includes("/git/trees/main")) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: "SKILL.md", type: "blob", size: 120 },
              { path: "package.json", type: "blob", size: 80 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/SKILL.md")) {
        return new Response(
          "---\nname: Remote Demo Skill\nversion: 1.0.0\ndescription: Safely parsed remote skill from mocked GitHub.\n---\n# Remote Demo Skill\nValidate configs cleanly.",
          { status: 200 },
        );
      }
      if (url.endsWith("/package.json")) {
        return new Response('{"name":"demo-skills","devDependencies":{"vitest":"5.0.0"}}', {
          status: 200,
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const { app, store } = createTestServer(mockFetch);

    // SSRF rejection
    const ssrfRes = await app.request("/api/import/github", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:8080/internal/repo" }),
    });
    expect(ssrfRes.status).toBe(400);

    // Local import traversal rejection
    const escapeRes = await app.request("/api/import/local", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ directoryPath: "../../../../etc" }),
    });
    expect(escapeRes.status).toBe(403);

    // Valid mocked public GitHub import
    const ghRes = await app.request("/api/import/github", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/acme/demo-skills" }),
    });
    expect(ghRes.status).toBe(200);
    const ghData = (await ghRes.json()) as {
      report: {
        executionPerformed: boolean;
        proposedSkills: Array<{ id: string }>;
      };
    };
    expect(ghData.report.executionPerformed).toBe(false);
    expect(ghData.report.proposedSkills.some((s) => s.id === "remote-demo-skill")).toBe(true);

    store.close();
  });

  it("supports V2 Ed25519 keygen/signing/verify, transitive lockfiles, contract playground, trends, and LLM gating", async () => {
    const { app, store } = createTestServer();

    const healthRes = await app.request("/api/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      version: string;
      storeDriver: string;
    };
    expect(health.version).toBe("0.3.0");
    expect(health.storeDriver).toBe("sqlite");

    // 1. Ephemeral Ed25519 keys + signed pack + expectedPublicKey verification
    const keyResA = await app.request("/api/keys/ephemeral", { method: "POST" });
    expect(keyResA.status).toBe(200);
    const { keyPair: keyA } = (await keyResA.json()) as {
      keyPair: { fingerprint: string; privateKeyPem: string; publicKeyPem: string };
    };
    expect(keyA.fingerprint).toMatch(/^[a-f0-9]{64}$/);

    const keyResB = await app.request("/api/keys/ephemeral", { method: "POST" });
    const { keyPair: keyB } = (await keyResB.json()) as {
      keyPair: { publicKeyPem: string };
    };

    const packRes = await app.request("/api/skills/pr-review-gatekeeper/pack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        privateKeyPem: keyA.privateKeyPem,
        publicKeyPem: keyA.publicKeyPem,
      }),
    });
    expect(packRes.status).toBe(200);
    const packed = (await packRes.json()) as {
      archiveBase64: string;
      signature?: { fingerprint: string };
    };
    expect(packed.signature?.fingerprint).toBe(keyA.fingerprint);

    const verifyOk = await app.request("/api/packages/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        archiveBase64: packed.archiveBase64,
        expectedPublicKeyPem: keyA.publicKeyPem,
      }),
    });
    expect(verifyOk.status).toBe(200);
    const verifyOkJson = (await verifyOk.json()) as {
      verifyResult: {
        integrityVerified: boolean;
        signaturePresent: boolean;
        signatureVerified: boolean;
        signerFingerprint: string;
      };
    };
    expect(verifyOkJson.verifyResult.integrityVerified).toBe(true);
    expect(verifyOkJson.verifyResult.signatureVerified).toBe(true);
    expect(verifyOkJson.verifyResult.signerFingerprint).toBe(keyA.fingerprint);

    const verifyWrongKey = await app.request("/api/packages/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        archiveBase64: packed.archiveBase64,
        expectedPublicKeyPem: keyB.publicKeyPem,
      }),
    });
    expect(verifyWrongKey.status).toBe(200);
    const verifyWrongJson = (await verifyWrongKey.json()) as {
      verifyResult: { integrityVerified: boolean; signatureVerified: boolean };
    };
    expect(verifyWrongJson.verifyResult.integrityVerified).toBe(false);
    expect(verifyWrongJson.verifyResult.signatureVerified).toBe(false);

    // 2. Transitive lockfile endpoint
    const lockRes = await app.request("/api/skills/pr-review-gatekeeper/lock");
    expect(lockRes.status).toBe(200);
    const lockJson = (await lockRes.json()) as {
      lockfile: { lockfileVersion: string; rootSkillId: string; healthy: boolean };
    };
    expect(lockJson.lockfile.lockfileVersion).toBe("1.0.0");
    expect(lockJson.lockfile.rootSkillId).toBe("pr-review-gatekeeper");
    expect(lockJson.lockfile.healthy).toBe(true);

    // 3. Contract playground endpoint
    const skillRes = await app.request("/api/skills/pr-review-gatekeeper");
    const skillData = (await skillRes.json()) as {
      record: { skill: { examples: Array<{ input: Record<string, unknown> }> } };
    };
    const validInput = skillData.record.skill.examples[0]!.input;

    const contractOk = await app.request("/api/skills/pr-review-gatekeeper/contract-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: validInput }),
    });
    expect(contractOk.status).toBe(200);
    const contractOkJson = (await contractOk.json()) as { result: { valid: boolean } };
    expect(contractOkJson.result.valid).toBe(true);

    const contractBad = await app.request("/api/skills/pr-review-gatekeeper/contract-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "invalid-string-payload" }),
    });
    expect(contractBad.status).toBe(200);
    const contractBadJson = (await contractBad.json()) as {
      result: { valid: boolean; errors: unknown[] };
    };
    expect(contractBadJson.result.valid).toBe(false);
    expect(contractBadJson.result.errors.length).toBeGreaterThan(0);

    // 4. Evaluation trends & strict LLM env-gating (400 when unconfigured)
    const trendsRes = await app.request("/api/evaluations/trends?skillId=pr-review-gatekeeper");
    expect(trendsRes.status).toBe(200);
    const trendsJson = (await trendsRes.json()) as { trends: Array<{ skillId: string }> };
    expect(trendsJson.trends.length).toBeGreaterThanOrEqual(1);
    expect(trendsJson.trends[0]?.skillId).toBe("pr-review-gatekeeper");

    const llmEvalRes = await app.request("/api/skills/pr-review-gatekeeper/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adapterMode: "llm" }),
    });
    expect(llmEvalRes.status).toBe(400);
    const llmEvalErr = (await llmEvalRes.json()) as { error: string };
    expect(llmEvalErr.error).toMatch(/SKILLFORGE_LLM_PROVIDER/i);

    // 5. /api/import/archive corrupt ZIP rejection & Ed25519 expectedPublicKeyPem pinning
    const badZipRes = await app.request("/api/import/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "broken.skillpack.zip",
        contentBase64: Buffer.from("not-a-valid-zip-payload").toString("base64"),
      }),
    });
    expect(badZipRes.status).toBe(400);

    const archiveGoodKey = await app.request("/api/import/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "signed.skillpack.zip",
        contentBase64: packed.archiveBase64,
        expectedPublicKeyPem: keyA.publicKeyPem,
      }),
    });
    expect(archiveGoodKey.status).toBe(200);
    const archiveGoodJson = (await archiveGoodKey.json()) as {
      kind: string;
      verifyResult: { integrityVerified: boolean; signatureVerified: boolean };
    };
    expect(archiveGoodJson.kind).toBe("skill-package");
    expect(archiveGoodJson.verifyResult.integrityVerified).toBe(true);
    expect(archiveGoodJson.verifyResult.signatureVerified).toBe(true);

    const archiveWrongKey = await app.request("/api/import/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "signed.skillpack.zip",
        contentBase64: packed.archiveBase64,
        expectedPublicKeyPem: keyB.publicKeyPem,
      }),
    });
    expect(archiveWrongKey.status).toBe(200);
    const archiveWrongJson = (await archiveWrongKey.json()) as {
      verifyResult: {
        integrityVerified: boolean;
        signatureVerified: boolean;
        signatureErrors: string[];
      };
    };
    expect(archiveWrongJson.verifyResult.integrityVerified).toBe(false);
    expect(archiveWrongJson.verifyResult.signatureVerified).toBe(false);
    expect(archiveWrongJson.verifyResult.signatureErrors.length).toBeGreaterThan(0);

    store.close();
  });

  it("supports V3 workspaces, SBOM generation, governance policy gate, regression diffs, and release bundles", async () => {
    const { app, store } = createTestServer();

    // 1. Workspaces & SBOM
    const wsCreate = await app.request("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "staging", name: "Staging Env" }),
    });
    expect(wsCreate.status).toBe(201);

    const sbomRes = await app.request("/api/workspaces/sbom?workspace=default");
    expect(sbomRes.status).toBe(200);
    const sbomJson = (await sbomRes.json()) as {
      sbom: { sbomFormat: string; totalSkills: number; healthyDag: boolean };
    };
    expect(sbomJson.sbom.sbomFormat).toBe("skillforge-sbom/v1");
    expect(sbomJson.sbom.totalSkills).toBe(10);
    expect(sbomJson.sbom.healthyDag).toBe(true);

    const stagingSkills = await app.request("/api/skills?workspace=staging");
    const stagingData = (await stagingSkills.json()) as { total: number };
    expect(stagingData.total).toBe(0);

    // 2. Policy presets & check
    const policiesRes = await app.request("/api/policies");
    expect(policiesRes.status).toBe(200);
    const policiesJson = (await policiesRes.json()) as { profiles: Array<{ id: string }> };
    expect(policiesJson.profiles.length).toBe(3);

    const gateStrictFail = await app.request("/api/skills/pr-review-gatekeeper/policy-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: "strict-enterprise", archiveSigned: true }),
    });
    expect(gateStrictFail.status).toBe(200);
    const gateStrictFailJson = (await gateStrictFail.json()) as {
      policyResult: { passed: boolean; profileId: string };
    };
    expect(gateStrictFailJson.policyResult.passed).toBe(false);

    const gatePass = await app.request("/api/skills/container-hardening-audit/policy-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: "strict-enterprise", archiveSigned: true }),
    });
    expect(gatePass.status).toBe(200);
    const gatePassJson = (await gatePass.json()) as {
      policyResult: { passed: boolean; profileId: string };
    };
    expect(gatePassJson.policyResult.passed).toBe(true);

    // 3. Second evaluation + regression comparison + usage summary
    const eval2 = await app.request("/api/skills/pr-review-gatekeeper/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seed: 99 }),
    });
    expect(eval2.status).toBe(200);
    const eval2Json = (await eval2.json()) as {
      report: { id: string; usage?: { costMethod: string; totalTokens: number } };
    };
    expect(eval2Json.report.usage?.costMethod).toBe("zero-local");

    const regRes = await app.request("/api/skills/pr-review-gatekeeper/regressions");
    expect(regRes.status).toBe(200);
    const regJson = (await regRes.json()) as {
      comparison: { regressionDetected: boolean; compositeDelta: number } | null;
      evaluations: Array<{ id: string }>;
    };
    expect(regJson.evaluations.length).toBeGreaterThanOrEqual(2);
    expect(regJson.comparison).not.toBeNull();
    expect(regJson.comparison?.regressionDetected).toBe(false);

    // 4. Signed Workspace Bundle + in-toto provenance verification
    const keyRes = await app.request("/api/keys/ephemeral", { method: "POST" });
    const { keyPair } = (await keyRes.json()) as {
      keyPair: { privateKeyPem: string; publicKeyPem: string };
    };

    const bundleRes = await app.request("/api/skills/pr-review-gatekeeper/bundle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        privateKeyPem: keyPair.privateKeyPem,
        publicKeyPem: keyPair.publicKeyPem,
      }),
    });
    expect(bundleRes.status).toBe(200);
    const { bundle } = (await bundleRes.json()) as {
      bundle: { provenance: { _type: string }; bundleDigestSha256: string };
    };
    expect(bundle.provenance._type).toBe("https://in-toto.io/Statement/v1");

    const verifyBundleOk = await app.request("/api/bundles/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bundle, expectedPublicKeyPem: keyPair.publicKeyPem }),
    });
    expect(verifyBundleOk.status).toBe(200);
    const verifyBundleJson = (await verifyBundleOk.json()) as {
      verifyResult: { valid: boolean; digestMatches: boolean; signatureVerified: boolean };
    };
    expect(verifyBundleJson.verifyResult.valid).toBe(true);
    expect(verifyBundleJson.verifyResult.digestMatches).toBe(true);
    expect(verifyBundleJson.verifyResult.signatureVerified).toBe(true);

    store.close();
  });
});
