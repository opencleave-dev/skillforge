import { useEffect, useMemo, useState } from "react";
import {
  PACKAGE_SCHEMA_VERSION,
  type DependencyGraphReport,
  type DependencyNode,
  type SkillLockfile,
  type SkillPackage,
} from "@skillforge/core";
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  ShieldAlert,
  Wrench,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api } from "../lib/api.js";
import { RiskBadge } from "./Charts.js";

const ADVERSARIAL_CYCLE_PREVIEW: SkillPackage[] = [
  {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id: "cycle-alpha",
    name: "Cycle Alpha",
    version: "1.0.0",
    category: "workflow",
    description: "Adversarial cycle preview node depending on Cycle Beta ^2.0.0.",
    author: { name: "Preview Fixture" },
    license: "MIT",
    compatibility: { modelIndependent: true, runtimes: ["open-agent-spec"] },
    instructions: {
      summary: "Node A in cycle preview.",
      markdown: "# Cycle Alpha\nPreview cycle fixture node A.",
      whenToUse: ["Graph cycle visualization preview"],
      antiPatterns: ["Circular dependencies"],
    },
    examples: [{ title: "ex", input: { x: 1 }, expectedBehavior: "Cycle preview" }],
    contracts: {
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    },
    requiredTools: [{ name: "fs.read", purpose: "Read", required: true }],
    dependencies: [{ skillId: "cycle-beta", versionRange: "^2.0.0" }],
    permissions: {
      filesystem: "read",
      filesystemPaths: ["src/**"],
      network: "none",
      networkHosts: [],
      subprocess: "none",
      subprocessAllowlist: [],
      envSecrets: [],
      riskClass: "medium",
    },
    tests: [
      { id: "ca-1", name: "t", description: "test", input: { x: 1 }, category: "correctness" },
    ],
  },
  {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id: "cycle-beta",
    name: "Cycle Beta",
    version: "1.0.0",
    category: "workflow",
    description: "Adversarial cycle node B requiring shell.exec and depending on Cycle Gamma.",
    author: { name: "Preview Fixture" },
    license: "MIT",
    compatibility: { modelIndependent: true, runtimes: ["open-agent-spec"] },
    instructions: {
      summary: "Node B in cycle preview.",
      markdown: "# Cycle Beta\nPreview cycle fixture node B.",
      whenToUse: ["Graph cycle visualization preview"],
      antiPatterns: ["Circular dependencies"],
    },
    examples: [{ title: "ex", input: { x: 1 }, expectedBehavior: "Cycle preview" }],
    contracts: {
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    },
    requiredTools: [{ name: "shell.exec", purpose: "Exec", required: true }],
    dependencies: [{ skillId: "cycle-gamma", versionRange: "^1.0.0" }],
    permissions: {
      filesystem: "read",
      filesystemPaths: ["src/**"],
      network: "none",
      networkHosts: [],
      subprocess: "restricted",
      subprocessAllowlist: ["echo"],
      envSecrets: [],
      riskClass: "high",
    },
    tests: [
      { id: "cb-1", name: "t", description: "test", input: { x: 1 }, category: "correctness" },
    ],
  },
  {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id: "cycle-gamma",
    name: "Cycle Gamma",
    version: "1.0.0",
    category: "workflow",
    description: "Adversarial cycle node C closing back to Cycle Alpha and missing dep.",
    author: { name: "Preview Fixture" },
    license: "MIT",
    compatibility: { modelIndependent: true, runtimes: ["open-agent-spec"] },
    instructions: {
      summary: "Node C in cycle preview.",
      markdown: "# Cycle Gamma\nPreview cycle fixture node C.",
      whenToUse: ["Graph cycle visualization preview"],
      antiPatterns: ["Circular dependencies"],
    },
    examples: [{ title: "ex", input: { x: 1 }, expectedBehavior: "Cycle preview" }],
    contracts: {
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    },
    requiredTools: [{ name: "fs.read", purpose: "Read", required: true }],
    dependencies: [
      { skillId: "cycle-alpha", versionRange: "^1.0.0" },
      { skillId: "nonexistent-helper", versionRange: "^1.0.0" },
    ],
    permissions: {
      filesystem: "read",
      filesystemPaths: ["src/**"],
      network: "none",
      networkHosts: [],
      subprocess: "none",
      subprocessAllowlist: [],
      envSecrets: [],
      riskClass: "medium",
    },
    tests: [
      { id: "cg-1", name: "t", description: "test", input: { x: 1 }, category: "correctness" },
    ],
  },
];

export function DependencyGraphView() {
  const [graph, setGraph] = useState<DependencyGraphReport | null>(null);
  const [showTools, setShowTools] = useState(true);
  const [previewCycle, setPreviewCycle] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeLockfile, setNodeLockfile] = useState<SkillLockfile | null>(null);

  useEffect(() => {
    let active = true;
    const req = previewCycle ? api.previewGraph(ADVERSARIAL_CYCLE_PREVIEW) : api.getGraph();
    req
      .then((res) => {
        if (active) {
          setGraph(res.graph);
          setSelectedNodeId(res.graph.nodes[0]?.id ?? null);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [previewCycle]);

  const layout = useMemo(() => {
    if (!graph) return { nodes: [], edges: [], width: 900, height: 520 };
    const visibleNodes = showTools
      ? graph.nodes
      : graph.nodes.filter((n) => n.nodeType === "skill");
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = graph.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));

    const skillNodes = visibleNodes.filter((n) => n.nodeType === "skill");
    const toolNodes = visibleNodes.filter((n) => n.nodeType === "tool");

    // Split skills into dependents (left) and leaves/targets (middle)
    const hasSkillDeps = new Set(
      visibleEdges.filter((e) => e.edgeType === "skill-dependency").map((e) => e.from),
    );
    const tier0 = skillNodes.filter((n) => hasSkillDeps.has(n.id));
    const tier1 = skillNodes.filter((n) => !hasSkillDeps.has(n.id));
    const colA = tier0.length > 0 ? tier0 : skillNodes.slice(0, Math.ceil(skillNodes.length / 2));
    const colB = tier0.length > 0 ? tier1 : skillNodes.slice(Math.ceil(skillNodes.length / 2));

    const maxRows = Math.max(colA.length, colB.length, toolNodes.length, 3);
    const height = Math.max(460, maxRows * 74 + 80);
    const width = showTools ? 980 : 720;

    const coords = new Map<string, { x: number; y: number }>();
    const placeColumn = (col: DependencyNode[], x: number) => {
      const gap = (height - 80) / Math.max(1, col.length);
      col.forEach((n, idx) => {
        coords.set(n.id, { x, y: 55 + idx * gap + gap / 2 });
      });
    };

    placeColumn(colA, 180);
    placeColumn(colB, 490);
    if (showTools) {
      placeColumn(toolNodes, 825);
    }

    return { nodes: visibleNodes, edges: visibleEdges, coords, width, height };
  }, [graph, showTools]);

  const selectedNode = graph?.nodes.find((n) => n.id === selectedNodeId) ?? null;

  return (
    <div className="space-y-4">
      {/* Controls & Health Banner */}
      <div className="sf-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {graph?.healthy ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
          )}
          <div>
            <h2 className="text-base font-semibold">Skill & Tool Dependency Graph</h2>
            <p className="text-xs sf-muted">
              {graph
                ? graph.healthy
                  ? `Healthy DAG — ${graph.nodes.length} nodes, ${graph.edges.length} edges, 0 cycles, 0 version conflicts.`
                  : `Issues detected — ${graph.cycles.length} cycle(s), ${graph.missingDependencies.length} missing dep(s), ${graph.versionConflicts.length} version conflict(s).`
                : "Building dependency graph…"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTools((v) => !v)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
              showTools ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/40" : "sf-panel-2 sf-muted"
            }`}
          >
            <Wrench className="w-3.5 h-3.5 inline mr-1" />
            {showTools ? "Tool Nodes: Shown" : "Tool Nodes: Hidden"}
          </button>

          <button
            type="button"
            onClick={() => setPreviewCycle((v) => !v)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
              previewCycle
                ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                : "sf-panel-2 sf-muted hover:text-white"
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5 inline mr-1" />
            {previewCycle ? "Exit Cycle Fixture Preview" : "Preview Cycle & Conflict Fixture"}
          </button>

          <div className="flex items-center sf-panel-2 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)))}
              aria-label="Zoom out graph"
              className="p-1.5 hover:bg-slate-500/15"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 text-[11px] font-mono">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.15).toFixed(2)))}
              aria-label="Zoom in graph"
              className="p-1.5 hover:bg-slate-500/15"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Diagnostic Alert Cards (if cycles/conflicts/escalations exist) */}
      {graph &&
        (graph.cycles.length > 0 ||
          graph.missingDependencies.length > 0 ||
          graph.versionConflicts.length > 0 ||
          graph.unsafePermissionChains.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {graph.cycles.map((cycle, i) => (
              <div
                key={i}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-rose-300"
              >
                <div className="font-semibold">Dependency Cycle Detected</div>
                <div className="font-mono mt-1">{cycle.join(" → ")}</div>
              </div>
            ))}
            {graph.versionConflicts.map((vc, i) => (
              <div
                key={i}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-300"
              >
                <div className="font-semibold">Version Incompatibility</div>
                <div className="mt-1">{vc.reason}</div>
              </div>
            ))}
            {graph.missingDependencies.map((md, i) => (
              <div
                key={i}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-rose-300"
              >
                <div className="font-semibold">Missing Dependency</div>
                <div className="font-mono mt-1">
                  {md.fromSkillId} requires {md.missingSkillId} ({md.versionRange})
                </div>
              </div>
            ))}
            {graph.unsafePermissionChains.map((up, i) => (
              <div
                key={i}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-300"
              >
                <div className="font-semibold">Transitive Privilege Escalation</div>
                <div className="mt-1">{up.reason}</div>
              </div>
            ))}
          </div>
        )}

      {/* Interactive SVG Canvas + Node Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-8 sf-panel rounded-xl p-3 overflow-auto">
          <svg
            width={layout.width * zoom}
            height={layout.height * zoom}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label="Interactive skill and tool dependency graph"
            className="mx-auto"
          >
            <defs>
              <marker
                id="arrow-skill"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
              </marker>
              <marker
                id="arrow-conflict"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
              </marker>
              <marker
                id="arrow-tool"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#06b6d4" />
              </marker>
            </defs>

            {layout.edges.map((edge) => {
              const fromPt = layout.coords?.get(edge.from);
              const toPt = layout.coords?.get(edge.to);
              if (!fromPt || !toPt) return null;
              const isAlert = edge.inCycle || edge.satisfied === false;
              const stroke = isAlert
                ? "#ef4444"
                : edge.edgeType === "skill-dependency"
                  ? "#f59e0b"
                  : "#06b6d4";
              const marker = isAlert
                ? "url(#arrow-conflict)"
                : edge.edgeType === "skill-dependency"
                  ? "url(#arrow-skill)"
                  : "url(#arrow-tool)";
              const sameColumn = Math.abs(fromPt.x - toPt.x) < 20;
              const x1 = sameColumn ? fromPt.x - 100 : fromPt.x + 100;
              const x2 = sameColumn ? toPt.x - 104 : toPt.x - 104;
              const midX = sameColumn ? x1 - 75 : (x1 + x2) / 2;
              const labelX = sameColumn ? Math.max(26, x1 - 48) : midX;
              return (
                <g key={edge.id}>
                  <path
                    d={`M ${x1} ${fromPt.y} C ${midX} ${fromPt.y}, ${midX} ${toPt.y}, ${x2} ${toPt.y}`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isAlert ? 2.4 : 1.5}
                    strokeOpacity={edge.edgeType === "tool-requirement" ? 0.5 : 0.85}
                    strokeDasharray={edge.optional ? "4 4" : undefined}
                    markerEnd={marker}
                  />
                  {edge.versionRange && (
                    <text
                      x={labelX}
                      y={(fromPt.y + toPt.y) / 2 - 5}
                      textAnchor="middle"
                      fontSize="10"
                      fill={stroke}
                      className="font-mono"
                    >
                      {edge.versionRange}
                    </text>
                  )}
                </g>
              );
            })}

            {layout.nodes.map((node) => {
              const pos = layout.coords?.get(node.id);
              if (!pos) return null;
              const isSelected = node.id === selectedNodeId;
              const isAlert = node.inCycle || node.missing || node.hasVersionConflict;
              const border = isAlert
                ? "#ef4444"
                : isSelected
                  ? "#f59e0b"
                  : node.nodeType === "tool"
                    ? "#06b6d4"
                    : "#334155";
              return (
                <g
                  key={node.id}
                  transform={`translate(${pos.x - 100}, ${pos.y - 24})`}
                  onClick={() => setSelectedNodeId(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedNodeId(node.id);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`Inspect node ${node.label}`}
                  className="cursor-pointer focus:outline-none"
                >
                  <rect
                    width={200}
                    height={48}
                    rx={8}
                    fill={node.nodeType === "tool" ? "#0f1c24" : "#141b26"}
                    stroke={border}
                    strokeWidth={isSelected || isAlert ? 2 : 1.2}
                  />
                  <text x={10} y={19} fontSize="11" fontWeight="600" fill="#f1f5f9">
                    {node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label}
                  </text>
                  <text
                    x={10}
                    y={36}
                    fontSize="10"
                    fill={isAlert ? "#fca5a5" : "#94a3b8"}
                    className="font-mono"
                  >
                    {node.nodeType === "tool"
                      ? `tool • risk:${node.effectiveRisk}`
                      : `v${node.version ?? "?"} • eff:${node.effectiveRisk}`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Selected Node Details */}
        <aside className="xl:col-span-4 sf-panel rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <GitBranch className="w-4 h-4 text-amber-400" />
            Node Risk & Edge Inspector
          </h3>
          {selectedNode ? (
            <div className="space-y-3 text-xs">
              <div>
                <div className="font-semibold text-sm">{selectedNode.label}</div>
                <div className="font-mono text-amber-400">{selectedNode.id}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <RiskBadge risk={selectedNode.directRisk} />
                <span className="font-mono px-2 py-0.5 rounded sf-inset">
                  effective: {selectedNode.effectiveRisk}
                </span>
              </div>
              {selectedNode.privilegeEscalation && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-300">
                  Transitive risk escalated above direct declaration due to downstream dependencies.
                </div>
              )}
              <div className="space-y-1">
                <div className="font-semibold sf-muted">Connected Edges</div>
                {graph?.edges
                  .filter((e) => e.from === selectedNode.id || e.to === selectedNode.id)
                  .map((e) => (
                    <div
                      key={e.id}
                      className="sf-inset rounded px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      {e.from.replace(/^skill:/, "")} → {e.to}{" "}
                      {e.versionRange ? `(${e.versionRange})` : ""}
                      {e.conflictReason && (
                        <div className="text-rose-400 mt-0.5">{e.conflictReason}</div>
                      )}
                    </div>
                  ))}
              </div>
              {selectedNode.nodeType === "skill" &&
                selectedNode.skillId &&
                !selectedNode.missing &&
                !previewCycle && (
                  <div className="pt-2 border-t sf-border space-y-2">
                    <button
                      type="button"
                      onClick={() => {
                        api
                          .getSkillLockfile(selectedNode.skillId!)
                          .then((res) => setNodeLockfile(res.lockfile))
                          .catch(() => setNodeLockfile(null));
                      }}
                      className="w-full px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-cyan-500/50"
                    >
                      Resolve Transitive Lockfile
                    </button>
                    {nodeLockfile && nodeLockfile.rootSkillId === selectedNode.skillId && (
                      <div className="sf-inset rounded-lg p-2.5 font-mono text-[11px] space-y-1">
                        <div className="text-cyan-400">
                          {nodeLockfile.resolvedSkills.length} locked skill(s) • maxRisk:
                          {nodeLockfile.maxEffectiveRisk}
                        </div>
                        <div className="sf-muted">
                          {nodeLockfile.resolvedSkills
                            .map((s) => `${s.skillId}@${s.version}`)
                            .join(", ")}
                        </div>
                      </div>
                    )}
                  </div>
                )}
            </div>
          ) : (
            <p className="text-xs sf-muted">
              Click any graph node to inspect its edges and transitive risk.
            </p>
          )}
        </aside>
      </div>

      {/* Accessible Node & Transitive Risk Matrix */}
      {graph && (
        <div className="sf-panel rounded-xl p-4 space-y-2">
          <h3 className="text-xs font-semibold">
            Accessible Dependency & Transitive Risk Matrix ({graph.nodes.length} nodes)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead>
                <tr className="border-b sf-border sf-muted">
                  <th className="py-1.5 pr-3">Node</th>
                  <th className="py-1.5 pr-3">Type</th>
                  <th className="py-1.5 pr-3">Version</th>
                  <th className="py-1.5 pr-3">Direct Risk</th>
                  <th className="py-1.5 pr-3">Effective Risk</th>
                  <th className="py-1.5">Flags</th>
                </tr>
              </thead>
              <tbody>
                {graph.nodes.map((n) => {
                  const flags = [
                    n.inCycle ? "cycle" : "",
                    n.missing ? "missing" : "",
                    n.hasVersionConflict ? "version-conflict" : "",
                    n.privilegeEscalation ? "transitive-escalation" : "",
                  ].filter(Boolean);
                  return (
                    <tr
                      key={n.id}
                      onClick={() => setSelectedNodeId(n.id)}
                      className="border-b sf-border/40 hover:bg-slate-500/10 cursor-pointer"
                    >
                      <td className="py-1.5 pr-3 text-amber-300">{n.label}</td>
                      <td className="py-1.5 pr-3">{n.nodeType}</td>
                      <td className="py-1.5 pr-3 sf-muted">{n.version ?? "—"}</td>
                      <td className="py-1.5 pr-3">{n.directRisk}</td>
                      <td className="py-1.5 pr-3">{n.effectiveRisk}</td>
                      <td className="py-1.5">
                        {flags.length > 0 ? (
                          <span className="text-rose-400">{flags.join(", ")}</span>
                        ) : (
                          <span className="text-emerald-400">ok</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
