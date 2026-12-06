import { buildDependencyGraph } from "../graph/dependency-graph.js";
import type {
  BundleVerifyResult,
  DependencyGraphReport,
  InTotoStatement,
  RiskClass,
  SkillPackage,
  WorkspaceReleaseBundle,
  WorkspaceSbom,
} from "../types.js";
import { resolveSkillLockfile } from "./lockfile.js";
import { sha256Text, signPayloadWithKey, verifyChecksumsSignature } from "./signing.js";

const BUNDLE_SIGNED_FILE = "BUNDLE_DIGEST.sha256";

function buildStatementDigestPayload(params: {
  bundleId: string;
  workspaceId: string;
  rootSkillId: string;
  rootVersion: string;
  maxEffectiveRisk: RiskClass;
  lockfileHealthy: boolean;
  manifestDigests: Record<string, string>;
}): string {
  const lines = Object.entries(params.manifestDigests)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, sha]) => `${sha}  ${id}`);
  return [
    `bundle:${params.bundleId}`,
    `workspace:${params.workspaceId}`,
    `root:${params.rootSkillId}@${params.rootVersion}`,
    `risk:${params.maxEffectiveRisk}`,
    `healthy:${String(params.lockfileHealthy)}`,
    ...lines,
    "",
  ].join("\n");
}

function validateProvenanceStatement(
  bundle: WorkspaceReleaseBundle,
  computedDigests: Record<string, string>,
  errors: string[],
): void {
  const prov = bundle.provenance;
  if (!prov || typeof prov !== "object") {
    errors.push("Missing in-toto provenance statement in release bundle.");
    return;
  }
  if (prov._type !== "https://in-toto.io/Statement/v1") {
    errors.push(`Unsupported provenance _type '${String(prov._type)}'.`);
  }
  if (prov.predicateType !== "https://skillforge.dev/attestations/skill-release/v1") {
    errors.push(`Unsupported provenance predicateType '${String(prov.predicateType)}'.`);
  }

  const expectedSubjects = new Map(
    Object.entries(computedDigests).map(([id, sha]) => [`skillforge://skill/${id}`, sha]),
  );
  if (!Array.isArray(prov.subject) || prov.subject.length !== expectedSubjects.size) {
    errors.push("Provenance subject count mismatch against resolved bundle skills.");
  } else {
    const seen = new Set<string>();
    for (const sub of prov.subject) {
      const expectedSha = expectedSubjects.get(sub.name);
      if (!expectedSha || seen.has(sub.name)) {
        errors.push(`Unexpected or duplicate provenance subject '${String(sub.name)}'.`);
        continue;
      }
      seen.add(sub.name);
      if (sub.digest?.sha256 !== expectedSha) {
        errors.push(`Provenance subject SHA-256 mismatch for '${sub.name}'.`);
      }
    }
  }

  const pred = prov.predicate;
  if (!pred || typeof pred !== "object") {
    errors.push("Missing provenance predicate block.");
    return;
  }
  if (pred.bundleId !== bundle.bundleId) {
    errors.push("Provenance predicate bundleId mismatch.");
  }
  if (pred.workspaceId !== bundle.workspaceId) {
    errors.push("Provenance predicate workspaceId mismatch.");
  }
  if (pred.lockfileHealthy !== bundle.lockfile.healthy) {
    errors.push("Provenance predicate lockfileHealthy mismatch.");
  }
  if (pred.maxEffectiveRisk !== bundle.lockfile.maxEffectiveRisk) {
    errors.push("Provenance predicate maxEffectiveRisk mismatch.");
  }
  if (pred.resolvedSkillCount !== bundle.lockfile.resolvedSkills.length) {
    errors.push("Provenance predicate resolvedSkillCount mismatch.");
  }
}

/**
 * Creates an in-toto Statement v1 provenance envelope describing resolved bundle artifacts.
 */
export function createInTotoStatement(params: {
  bundleId: string;
  workspaceId: string;
  lockfile: WorkspaceReleaseBundle["lockfile"];
  manifestDigests: Record<string, string>;
  evalConfigVersion?: string;
}): InTotoStatement {
  const subjects = Object.entries(params.manifestDigests)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, digest]) => ({
      name: `skillforge://skill/${id}`,
      digest: { sha256: digest },
    }));

  return {
    _type: "https://in-toto.io/Statement/v1",
    subject: subjects,
    predicateType: "https://skillforge.dev/attestations/skill-release/v1",
    predicate: {
      bundleId: params.bundleId,
      workspaceId: params.workspaceId,
      builderId: "https://skillforge.dev/builder/v3",
      evalConfigVersion: params.evalConfigVersion ?? "eval-config/3.0.0",
      lockfileHealthy: params.lockfile.healthy,
      maxEffectiveRisk: params.lockfile.maxEffectiveRisk,
      resolvedSkillCount: params.lockfile.resolvedSkills.length,
      generatedAt: params.lockfile.generatedAt,
    },
  };
}

/**
 * Packages a root skill and its full transitive dependency closure into an optionally signed release bundle.
 */
export async function buildWorkspaceBundle(
  rootSkillId: string,
  catalogSkills: SkillPackage[],
  options: {
    workspaceId?: string;
    evalConfigVersion?: string;
    signingKey?: { privateKeyPem: string; publicKeyPem?: string };
  } = {},
): Promise<WorkspaceReleaseBundle> {
  const lockfile = await resolveSkillLockfile(rootSkillId, catalogSkills);
  const byId = new Map(catalogSkills.map((s) => [s.id, s]));

  const skills: SkillPackage[] = [];
  const manifestDigests: Record<string, string> = {};
  for (const entry of lockfile.resolvedSkills) {
    const skill = byId.get(entry.skillId);
    if (!skill) continue;
    skills.push(skill);
    manifestDigests[entry.skillId] = entry.manifestSha256;
  }

  const workspaceId = options.workspaceId ?? "default";
  const bundleId = `bundle-${lockfile.rootSkillId}-${lockfile.rootVersion}`;
  const provenance = createInTotoStatement({
    bundleId,
    workspaceId,
    lockfile,
    manifestDigests,
    evalConfigVersion: options.evalConfigVersion,
  });

  const digestPayload = buildStatementDigestPayload({
    bundleId,
    workspaceId,
    rootSkillId: lockfile.rootSkillId,
    rootVersion: lockfile.rootVersion,
    maxEffectiveRisk: lockfile.maxEffectiveRisk,
    lockfileHealthy: lockfile.healthy,
    manifestDigests,
  });
  const bundleDigestSha256 = await sha256Text(digestPayload);
  const signature = options.signingKey
    ? await signPayloadWithKey(digestPayload, options.signingKey.privateKeyPem, {
        signedFile: BUNDLE_SIGNED_FILE,
        publicKeyPemOverride: options.signingKey.publicKeyPem,
      })
    : undefined;

  return {
    bundleFormat: "skillforge-bundle/v1",
    bundleId,
    workspaceId,
    createdAt: new Date().toISOString(),
    lockfile,
    skills,
    manifestDigests,
    provenance,
    bundleDigestSha256,
    signature,
  };
}

/**
 * Verifies digest integrity, lockfile closure health, and optional Ed25519 provenance on a release bundle.
 */
export async function verifyWorkspaceBundle(
  bundle: WorkspaceReleaseBundle,
  options: { expectedPublicKeyPem?: string } = {},
): Promise<BundleVerifyResult> {
  const errors: string[] = [];

  if (bundle.bundleFormat !== "skillforge-bundle/v1") {
    errors.push(`Unsupported bundleFormat '${String(bundle.bundleFormat)}'.`);
  }

  const computedDigests: Record<string, string> = {};
  for (const skill of bundle.skills) {
    const digest = await sha256Text(JSON.stringify(skill));
    computedDigests[skill.id] = digest;
    const expected = bundle.manifestDigests[skill.id];
    if (!expected || expected !== digest) {
      errors.push(`Manifest SHA-256 mismatch for bundled skill '${skill.id}'.`);
    }
  }

  if (bundle.skills.length !== bundle.lockfile.resolvedSkills.length) {
    errors.push("Bundle skills count does not match resolved lockfile closure.");
  }
  if (Object.keys(bundle.manifestDigests).length !== Object.keys(computedDigests).length) {
    errors.push("Bundle manifestDigests map contains unexpected or missing entries.");
  }

  for (const lockEntry of bundle.lockfile.resolvedSkills) {
    if (!computedDigests[lockEntry.skillId]) {
      errors.push(`Locked skill '${lockEntry.skillId}' is missing from bundle skills array.`);
    } else if (computedDigests[lockEntry.skillId] !== lockEntry.manifestSha256) {
      errors.push(`Lockfile SHA-256 mismatch for skill '${lockEntry.skillId}'.`);
    }
  }

  const digestPayload = buildStatementDigestPayload({
    bundleId: bundle.bundleId,
    workspaceId: bundle.workspaceId,
    rootSkillId: bundle.lockfile.rootSkillId,
    rootVersion: bundle.lockfile.rootVersion,
    maxEffectiveRisk: bundle.lockfile.maxEffectiveRisk,
    lockfileHealthy: bundle.lockfile.healthy,
    manifestDigests: computedDigests,
  });
  const actualBundleDigest = await sha256Text(digestPayload);
  const digestMatches = actualBundleDigest === bundle.bundleDigestSha256 && errors.length === 0;
  if (actualBundleDigest !== bundle.bundleDigestSha256) {
    errors.push("Bundle root SHA-256 digest mismatch.");
  }

  validateProvenanceStatement(bundle, computedDigests, errors);

  const recomputedLock = await resolveSkillLockfile(
    bundle.lockfile.rootSkillId,
    bundle.skills,
  ).catch((err) => {
    errors.push(err instanceof Error ? err.message : "Failed to resolve bundled lockfile.");
    return null;
  });
  const lockfileHealthy = Boolean(recomputedLock?.healthy);
  if (recomputedLock && !recomputedLock.healthy) {
    errors.push(...recomputedLock.issues);
  }

  let signaturePresent = false;
  let signatureVerified = false;
  let signerFingerprint: string | undefined;

  if (bundle.signature) {
    signaturePresent = true;
    const sigRes = await verifyChecksumsSignature(
      digestPayload,
      bundle.signature,
      options.expectedPublicKeyPem,
      BUNDLE_SIGNED_FILE,
    );
    signatureVerified = sigRes.valid;
    signerFingerprint = sigRes.fingerprint || undefined;
    errors.push(...sigRes.errors);
  } else if (options.expectedPublicKeyPem) {
    errors.push("Trusted public key was supplied, but release bundle is unsigned.");
  }

  const sigOk = signaturePresent ? signatureVerified : !options.expectedPublicKeyPem;

  return {
    valid: digestMatches && lockfileHealthy && sigOk && errors.length === 0,
    bundleId: bundle.bundleId,
    rootSkillId: bundle.lockfile.rootSkillId,
    digestMatches,
    lockfileHealthy,
    signaturePresent,
    signatureVerified,
    signerFingerprint,
    errors,
  };
}

/**
 * Generates an inventory SBOM across all skills in a workspace.
 */
export function generateWorkspaceSbom(
  skills: SkillPackage[],
  workspaceId: string = "default",
  existingGraph?: DependencyGraphReport,
): WorkspaceSbom {
  const graph = existingGraph ?? buildDependencyGraph(skills);
  const riskSummary: Record<RiskClass, number> = {
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
  };
  const licenses: Record<string, number> = {};
  const toolsSet = new Set<string>();

  const components = [...skills]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((skill) => {
      riskSummary[skill.permissions.riskClass] += 1;
      licenses[skill.license] = (licenses[skill.license] ?? 0) + 1;
      const toolNames = skill.requiredTools.map((t) => t.name).sort();
      for (const tool of toolNames) toolsSet.add(tool);
      return {
        id: skill.id,
        version: skill.version,
        category: skill.category,
        license: skill.license,
        riskClass: skill.permissions.riskClass,
        tools: toolNames,
        dependencies: skill.dependencies.map((d) => `${d.skillId}@${d.versionRange}`).sort(),
      };
    });

  return {
    sbomFormat: "skillforge-sbom/v1",
    workspaceId,
    generatedAt: new Date().toISOString(),
    totalSkills: skills.length,
    healthyDag: graph.healthy,
    riskSummary,
    licenses,
    externalTools: Array.from(toolsSet).sort(),
    components,
  };
}
