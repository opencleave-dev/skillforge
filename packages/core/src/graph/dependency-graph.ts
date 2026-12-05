import semver from "semver";
import type {
  DependencyEdge,
  DependencyGraphReport,
  DependencyNode,
  RiskClass,
  SkillPackage,
} from "../types.js";

const RISK_RANK: Record<RiskClass, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function maxRisk(a: RiskClass, b: RiskClass): RiskClass {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

function inferToolRisk(toolName: string): RiskClass {
  const lower = toolName.toLowerCase();
  if (lower.includes("shell") || lower.includes("exec") || lower.includes("bash")) {
    return "high";
  }
  if (lower.includes("http") || lower.includes("fetch") || lower.includes("write")) {
    return "medium";
  }
  return "low";
}

function canonicalCycleKey(cycle: string[]): string {
  if (cycle.length <= 1) return cycle.join("->");
  const core = cycle.slice(0, -1);
  let minIdx = 0;
  for (let i = 1; i < core.length; i++) {
    if ((core[i] ?? "") < (core[minIdx] ?? "")) {
      minIdx = i;
    }
  }
  const rotated = [...core.slice(minIdx), ...core.slice(0, minIdx)];
  return `${rotated.join("->")}->${rotated[0]}`;
}

/**
 * Builds the skill-to-skill and skill-to-tool dependency graph, detects cycles,
 * missing dependencies, semver incompatibilities, and transitive permission escalations.
 */
export function buildDependencyGraph(skills: SkillPackage[]): DependencyGraphReport {
  const skillMap = new Map<string, SkillPackage>();
  for (const skill of skills) {
    skillMap.set(skill.id, skill);
  }

  const nodesMap = new Map<string, DependencyNode>();
  const edges: DependencyEdge[] = [];
  const missingDependencies: DependencyGraphReport["missingDependencies"] = [];
  const versionConflicts: DependencyGraphReport["versionConflicts"] = [];

  // Track incoming constraints per target skill to detect disjoint/unsatisfied version requirements
  const constraintsByTarget = new Map<string, Array<{ skillId: string; versionRange: string }>>();

  for (const skill of skills) {
    nodesMap.set(`skill:${skill.id}`, {
      id: `skill:${skill.id}`,
      nodeType: "skill",
      skillId: skill.id,
      label: skill.name,
      version: skill.version,
      category: skill.category,
      directRisk: skill.permissions.riskClass,
      effectiveRisk: skill.permissions.riskClass,
    });

    for (const tool of skill.requiredTools) {
      const toolNodeId = `tool:${tool.name}`;
      if (!nodesMap.has(toolNodeId)) {
        const toolRisk = inferToolRisk(tool.name);
        nodesMap.set(toolNodeId, {
          id: toolNodeId,
          nodeType: "tool",
          toolName: tool.name,
          label: tool.name,
          directRisk: toolRisk,
          effectiveRisk: toolRisk,
        });
      }
      edges.push({
        id: `${skill.id}->tool:${tool.name}`,
        from: `skill:${skill.id}`,
        to: toolNodeId,
        edgeType: "tool-requirement",
        optional: !tool.required,
        satisfied: true,
      });
    }
  }

  for (const skill of skills) {
    for (const dep of skill.dependencies) {
      const target = skillMap.get(dep.skillId);
      const list = constraintsByTarget.get(dep.skillId) ?? [];
      list.push({ skillId: skill.id, versionRange: dep.versionRange });
      constraintsByTarget.set(dep.skillId, list);

      if (!target) {
        if (!nodesMap.has(`skill:${dep.skillId}`)) {
          nodesMap.set(`skill:${dep.skillId}`, {
            id: `skill:${dep.skillId}`,
            nodeType: "skill",
            skillId: dep.skillId,
            label: `${dep.skillId} (missing)`,
            directRisk: "high",
            effectiveRisk: "high",
            missing: true,
          });
        }
        missingDependencies.push({
          fromSkillId: skill.id,
          missingSkillId: dep.skillId,
          versionRange: dep.versionRange,
          optional: Boolean(dep.optional),
        });
        edges.push({
          id: `${skill.id}->skill:${dep.skillId}`,
          from: `skill:${skill.id}`,
          to: `skill:${dep.skillId}`,
          edgeType: "skill-dependency",
          versionRange: dep.versionRange,
          optional: dep.optional,
          satisfied: false,
          conflictReason: "Missing dependency in catalog.",
        });
      } else {
        const validRange = Boolean(semver.validRange(dep.versionRange));
        const satisfied = validRange && semver.satisfies(target.version, dep.versionRange);
        edges.push({
          id: `${skill.id}->skill:${dep.skillId}`,
          from: `skill:${skill.id}`,
          to: `skill:${dep.skillId}`,
          edgeType: "skill-dependency",
          versionRange: dep.versionRange,
          optional: dep.optional,
          satisfied,
          conflictReason: satisfied
            ? undefined
            : `Installed ${target.version} does not satisfy ${dep.versionRange}`,
        });
      }
    }
  }

  // Detect version conflicts
  for (const [targetId, reqs] of constraintsByTarget.entries()) {
    const target = skillMap.get(targetId);
    if (!target) continue;
    const incompatible = reqs.filter(
      (r) =>
        !semver.validRange(r.versionRange) || !semver.satisfies(target.version, r.versionRange),
    );
    if (incompatible.length > 0) {
      const targetNode = nodesMap.get(`skill:${targetId}`);
      if (targetNode) {
        targetNode.hasVersionConflict = true;
      }
      versionConflicts.push({
        targetSkillId: targetId,
        installedVersion: target.version,
        requiredBy: reqs,
        reason: `Installed version ${target.version} fails constraint(s): ${incompatible
          .map((x) => `${x.skillId} requires ${x.versionRange}`)
          .join("; ")}`,
      });
    }
  }

  // Cycle detection via DFS on skill-to-skill adjacency
  const state = new Map<string, "unvisited" | "visiting" | "visited">();
  const stack: string[] = [];
  const rawCycles = new Map<string, string[]>();
  const cycleNodeIds = new Set<string>();
  const cycleEdgePairs = new Set<string>();

  function dfs(skillId: string): void {
    state.set(skillId, "visiting");
    stack.push(skillId);
    const skill = skillMap.get(skillId);
    if (skill) {
      for (const dep of skill.dependencies) {
        if (!skillMap.has(dep.skillId)) continue;
        const nextState = state.get(dep.skillId) ?? "unvisited";
        if (nextState === "visiting") {
          const idx = stack.indexOf(dep.skillId);
          if (idx >= 0) {
            const cycle = [...stack.slice(idx), dep.skillId];
            rawCycles.set(canonicalCycleKey(cycle), cycle);
            for (let i = 0; i < cycle.length - 1; i++) {
              const a = cycle[i]!;
              const b = cycle[i + 1]!;
              cycleNodeIds.add(a);
              cycleNodeIds.add(b);
              cycleEdgePairs.add(`${a}->${b}`);
            }
          }
        } else if (nextState === "unvisited") {
          dfs(dep.skillId);
        }
      }
    }
    stack.pop();
    state.set(skillId, "visited");
  }

  for (const skill of skills) {
    if ((state.get(skill.id) ?? "unvisited") === "unvisited") {
      dfs(skill.id);
    }
  }

  for (const nodeId of cycleNodeIds) {
    const node = nodesMap.get(`skill:${nodeId}`);
    if (node) node.inCycle = true;
  }
  for (const edge of edges) {
    if (edge.edgeType === "skill-dependency") {
      const fromId = edge.from.replace(/^skill:/, "");
      const toId = edge.to.replace(/^skill:/, "");
      if (cycleEdgePairs.has(`${fromId}->${toId}`)) {
        edge.inCycle = true;
      }
    }
  }

  // Transitive risk propagation (bounded BFS per skill to handle cycles safely)
  const unsafePermissionChains: DependencyGraphReport["unsafePermissionChains"] = [];

  for (const skill of skills) {
    const visited = new Set<string>([skill.id]);
    const queue: string[] = [skill.id];
    let effective = skill.permissions.riskClass;
    const escalatingChain: string[] = [];

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const current = skillMap.get(currentId);
      if (!current) continue;
      for (const dep of current.dependencies) {
        const target = skillMap.get(dep.skillId);
        if (!target || visited.has(dep.skillId)) continue;
        visited.add(dep.skillId);
        queue.push(dep.skillId);
        if (RISK_RANK[target.permissions.riskClass] > RISK_RANK[effective]) {
          effective = maxRisk(effective, target.permissions.riskClass);
          escalatingChain.push(target.id);
        }
      }
    }

    const node = nodesMap.get(`skill:${skill.id}`);
    if (node) {
      node.effectiveRisk = effective;
      if (RISK_RANK[effective] > RISK_RANK[skill.permissions.riskClass]) {
        node.privilegeEscalation = true;
        unsafePermissionChains.push({
          skillId: skill.id,
          directRisk: skill.permissions.riskClass,
          effectiveRisk: effective,
          viaSkillIds: escalatingChain,
          reason: `Skill '${skill.id}' declares '${skill.permissions.riskClass}' risk directly, but transitively depends on higher-risk skills (${escalatingChain.join(", ")}) raising effective risk to '${effective}'.`,
        });
      }
    }
  }

  const cycles = Array.from(rawCycles.values());
  const requiredMissing = missingDependencies.filter((m) => !m.optional);

  return {
    nodes: Array.from(nodesMap.values()),
    edges,
    cycles,
    missingDependencies,
    versionConflicts,
    unsafePermissionChains,
    healthy: cycles.length === 0 && requiredMissing.length === 0 && versionConflicts.length === 0,
  };
}
