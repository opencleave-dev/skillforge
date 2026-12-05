import semver from "semver";
import { createAjvInstance } from "../schema/ajv-helper.js";
import { buildDependencyGraph } from "../graph/dependency-graph.js";
import type {
  ContractTestResult,
  RiskClass,
  SkillLockfile,
  SkillLockfileEntry,
  SkillPackage,
} from "../types.js";

const RISK_RANK: Record<RiskClass, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

async function sha256Text(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Resolves the full transitive dependency closure for a root skill into a deterministic
 * skillforge.lock.json descriptor, reporting cycles, missing dependencies, and version conflicts.
 */
export async function resolveSkillLockfile(
  rootSkillId: string,
  catalogSkills: SkillPackage[],
): Promise<SkillLockfile> {
  const byId = new Map(catalogSkills.map((s) => [s.id, s]));
  const root = byId.get(rootSkillId);
  if (!root) {
    throw new Error(`Root skill '${rootSkillId}' not found in catalog.`);
  }

  const visited = new Set<string>([root.id]);
  const queue: SkillPackage[] = [root];
  const closure: SkillPackage[] = [];
  const requiredByMap = new Map<string, Array<{ skillId: string; versionRange: string }>>();
  const issues: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    closure.push(current);

    for (const dep of current.dependencies) {
      const reqList = requiredByMap.get(dep.skillId) ?? [];
      reqList.push({ skillId: current.id, versionRange: dep.versionRange });
      requiredByMap.set(dep.skillId, reqList);

      const target = byId.get(dep.skillId);
      if (!target) {
        if (!dep.optional) {
          issues.push(
            `Missing required dependency '${dep.skillId}' (${dep.versionRange}) required by '${current.id}'.`,
          );
        }
        continue;
      }

      if (
        !semver.validRange(dep.versionRange) ||
        !semver.satisfies(target.version, dep.versionRange)
      ) {
        issues.push(
          `Incompatible version: '${target.id}@${target.version}' does not satisfy '${dep.versionRange}' required by '${current.id}'.`,
        );
      }

      if (!visited.has(target.id)) {
        visited.add(target.id);
        queue.push(target);
      }
    }
  }

  const closureGraph = buildDependencyGraph(closure);
  for (const cycle of closureGraph.cycles) {
    issues.push(`Dependency cycle detected: ${cycle.join(" -> ")}.`);
  }

  let maxEffectiveRisk: RiskClass = root.permissions.riskClass;
  const toolSet = new Set<string>();
  const resolvedSkills: SkillLockfileEntry[] = [];

  closure.sort((a, b) => a.id.localeCompare(b.id));
  for (const skill of closure) {
    if (RISK_RANK[skill.permissions.riskClass] > RISK_RANK[maxEffectiveRisk]) {
      maxEffectiveRisk = skill.permissions.riskClass;
    }
    for (const tool of skill.requiredTools) {
      toolSet.add(tool.name);
    }
    const manifestSha256 = await sha256Text(JSON.stringify(skill));
    resolvedSkills.push({
      skillId: skill.id,
      version: skill.version,
      category: skill.category,
      manifestSha256,
      riskClass: skill.permissions.riskClass,
      requiredBy: requiredByMap.get(skill.id) ?? [],
    });
  }

  return {
    lockfileVersion: "1.0.0",
    rootSkillId: root.id,
    rootVersion: root.version,
    generatedAt: new Date().toISOString(),
    healthy: issues.length === 0,
    maxEffectiveRisk,
    resolvedSkills,
    toolRequirements: Array.from(toolSet).sort(),
    issues,
  };
}

/**
 * Validates an arbitrary JSON input payload against a skill's declared contracts.inputSchema.
 */
export function testSkillInputContract(
  pkg: SkillPackage,
  inputPayload: unknown,
): ContractTestResult {
  const ajv = createAjvInstance();
  let validate;
  try {
    validate = ajv.compile(pkg.contracts.inputSchema);
  } catch (err) {
    return {
      valid: false,
      errors: [
        {
          path: "$",
          message:
            err instanceof Error
              ? `Invalid contracts.inputSchema: ${err.message}`
              : "Invalid contracts.inputSchema.",
        },
      ],
      normalizedInput: {},
    };
  }

  const valid = Boolean(validate(inputPayload));
  const errors = (validate.errors ?? []).map((err) => ({
    path: err.instancePath ? `$${err.instancePath.replaceAll("/", ".")}` : "$",
    message: err.message ?? "Contract validation failed.",
  }));

  return {
    valid,
    errors,
    normalizedInput:
      inputPayload && typeof inputPayload === "object" && !Array.isArray(inputPayload)
        ? (inputPayload as Record<string, unknown>)
        : {},
  };
}

/**
 * Generates a deterministic sample JSON payload satisfying contracts.inputSchema for interactive testing.
 */
export function generateSampleContractInput(
  inputSchema: Record<string, unknown>,
): Record<string, unknown> {
  const props =
    inputSchema.properties && typeof inputSchema.properties === "object"
      ? (inputSchema.properties as Record<string, Record<string, unknown>>)
      : {};
  const required = Array.isArray(inputSchema.required)
    ? (inputSchema.required as string[])
    : Object.keys(props);

  const sample: Record<string, unknown> = {};
  for (const key of new Set([...required, ...Object.keys(props).slice(0, 3)])) {
    const def = props[key];
    if (!def) {
      sample[key] = "sample-value";
      continue;
    }
    if (Array.isArray(def.enum) && def.enum.length > 0) {
      sample[key] = def.enum[0];
    } else if (def.type === "integer" || def.type === "number") {
      sample[key] = typeof def.minimum === "number" ? Math.max(1, def.minimum) : 1;
    } else if (def.type === "boolean") {
      sample[key] = true;
    } else if (def.type === "array") {
      sample[key] = ["item-1"];
    } else if (def.type === "object") {
      sample[key] = {};
    } else {
      const minLen = typeof def.minLength === "number" ? def.minLength : 4;
      sample[key] = minLen > 12 ? "sample-input-payload" : "src/index.ts";
    }
  }
  return sample;
}
