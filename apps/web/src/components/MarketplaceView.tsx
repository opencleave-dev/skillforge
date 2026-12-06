import { useEffect, useMemo, useState } from "react";
import {
  RUNTIME_TARGETS,
  SKILL_CATEGORIES,
  type SkillCatalogRecord,
  type SkillPackage,
  type WorkspaceSbom,
} from "@skillforge/core";
import {
  ArrowUpDown,
  Check,
  Code2,
  Download,
  FileSpreadsheet,
  FlaskConical,
  FolderInput,
  GitCompare,
  Package,
  Plus,
  Search,
  Shield,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../lib/api.js";
import { CategoryPill, DemoBadge, RiskBadge } from "./Charts.js";
import { ExportModal } from "./ExportModal.js";

export function MarketplaceView({
  skills,
  loading,
  searchInputRef,
  onOpenStudio,
  onOpenImport,
  onRunEval,
}: {
  skills: SkillCatalogRecord[];
  loading: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onOpenStudio: (skill?: SkillPackage) => void;
  onOpenImport: () => void;
  onRunEval: (skillId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [risk, setRisk] = useState<string>("all");
  const [runtime, setRuntime] = useState<string>("all");
  const [sort, setSort] = useState<"composite" | "safety" | "reliability" | "name">("composite");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  const [exportSkill, setExportSkill] = useState<SkillPackage | null>(null);
  const [sbom, setSbom] = useState<WorkspaceSbom | null>(null);
  const [showSbom, setShowSbom] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills
      .filter((r) => {
        if (category !== "all" && r.skill.category !== category) return false;
        if (risk !== "all" && r.skill.permissions.riskClass !== risk) return false;
        if (
          runtime !== "all" &&
          !r.skill.compatibility.runtimes.includes(
            runtime as SkillPackage["compatibility"]["runtimes"][number],
          )
        ) {
          return false;
        }
        if (!q) return true;
        return (
          r.skill.id.toLowerCase().includes(q) ||
          r.skill.name.toLowerCase().includes(q) ||
          r.skill.description.toLowerCase().includes(q) ||
          (r.skill.keywords ?? []).some((k) => k.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (sort === "name") return a.skill.name.localeCompare(b.skill.name);
        if (sort === "safety") {
          return (
            (b.latestEvaluation?.metrics.safety ?? 0) - (a.latestEvaluation?.metrics.safety ?? 0)
          );
        }
        if (sort === "reliability") {
          return (
            (b.latestEvaluation?.metrics.reliability ?? 0) -
            (a.latestEvaluation?.metrics.reliability ?? 0)
          );
        }
        return (
          (b.latestEvaluation?.metrics.compositeScore ?? 0) -
          (a.latestEvaluation?.metrics.compositeScore ?? 0)
        );
      });
  }, [skills, search, category, risk, runtime, sort]);

  const selectedRecord = useMemo(
    () => skills.find((s) => s.skill.id === selectedId) ?? null,
    [skills, selectedId],
  );

  const comparedRecords = useMemo(
    () =>
      compareIds
        .map((id) => skills.find((s) => s.skill.id === id))
        .filter((x): x is SkillCatalogRecord => Boolean(x)),
    [compareIds, skills],
  );

  useEffect(() => {
    if (!showCompare && !showSbom) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setShowCompare(false);
        setShowSbom(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showCompare, showSbom]);

  function toggleCompare(id: string) {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1]!, id];
      return [...prev, id];
    });
  }

  return (
    <div className="space-y-5">
      {/* Header & Search Controls */}
      <div className="sf-panel rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Verified Skills Registry</h2>
            <p className="text-xs sf-muted">
              Ranked by composite evaluation score, safety posture, and schema reliability — never
              by stars alone.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const res = await api.getWorkspaceSbom();
                setSbom(res.sbom);
                setShowSbom(true);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50 flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-amber-400" />
              Workspace SBOM
            </button>
            {compareIds.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={compareIds.length < 2}
                  onClick={() => setShowCompare(true)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 hover:bg-cyan-500/30 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  Compare ({compareIds.length}/2)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCompareIds([]);
                    setShowCompare(false);
                  }}
                  className="px-2 py-1.5 rounded-lg text-xs sf-muted hover:text-white"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 sf-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search skills, tags, tools, or IDs (press /)"
              aria-label="Search skills"
              className="w-full sf-inset rounded-lg pl-9 pr-3 py-2 text-xs focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="md:col-span-2">
            <select
              value={risk}
              onChange={(e) => setRisk(e.target.value)}
              aria-label="Filter by risk class"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs focus:outline-none focus:border-amber-500"
            >
              <option value="all">All Risk Tiers</option>
              <option value="low">Low Risk</option>
              <option value="medium">Medium Risk</option>
              <option value="high">High Risk</option>
              <option value="critical">Critical Risk</option>
            </select>
          </div>
          <div className="md:col-span-3">
            <select
              value={runtime}
              onChange={(e) => setRuntime(e.target.value)}
              aria-label="Filter by runtime"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs focus:outline-none focus:border-amber-500"
            >
              <option value="all">All Target Runtimes</option>
              {RUNTIME_TARGETS.map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2 flex items-center gap-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 sf-muted shrink-0" />
            <select
              value={sort}
              onChange={(e) =>
                setSort(e.target.value as "composite" | "safety" | "reliability" | "name")
              }
              aria-label="Sort skills"
              className="w-full sf-inset rounded-lg px-2 py-2 text-xs focus:outline-none focus:border-amber-500"
            >
              <option value="composite">Score: Composite</option>
              <option value="safety">Score: Safety</option>
              <option value="reliability">Score: Reliability</option>
              <option value="name">Name (A-Z)</option>
            </select>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => setCategory("all")}
            className={`px-2.5 py-1 rounded-md text-xs font-mono transition ${
              category === "all"
                ? "bg-amber-500 text-slate-950 font-semibold"
                : "sf-panel-2 sf-muted hover:text-white"
            }`}
          >
            all ({skills.length})
          </button>
          {SKILL_CATEGORIES.map((cat) => {
            const count = skills.filter((s) => s.skill.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-2.5 py-1 rounded-md text-xs font-mono transition ${
                  category === cat
                    ? "bg-amber-500 text-slate-950 font-semibold"
                    : "sf-panel-2 sf-muted hover:text-white"
                }`}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Grid + Detail Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div
          className={`${selectedRecord ? "xl:col-span-7" : "xl:col-span-12"} grid grid-cols-1 md:grid-cols-2 gap-3.5`}
        >
          {loading ? (
            <div className="col-span-full sf-panel rounded-xl p-8 text-center text-sm sf-muted">
              Loading skill packages from registry…
            </div>
          ) : filtered.length === 0 ? (
            <div className="col-span-full sf-panel rounded-xl p-8 text-center space-y-3">
              <p className="text-sm font-medium">
                {skills.length === 0
                  ? "This workspace has no skills yet"
                  : "No matching skills found"}
              </p>
              <p className="text-xs sf-muted">
                {skills.length === 0
                  ? "Import a repository or release archive, or author a brand-new skill in Studio."
                  : "Adjust filters or reset them to browse all skills in this workspace."}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {skills.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch("");
                      setCategory("all");
                      setRisk("all");
                      setRuntime("all");
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50"
                  >
                    Reset Filters
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-cyan-500/50 flex items-center gap-1.5"
                >
                  <FolderInput className="w-3.5 h-3.5 text-cyan-400" />
                  Import Repo / Archive
                </button>
                <button
                  type="button"
                  onClick={() => onOpenStudio()}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Open Authoring Studio
                </button>
              </div>
            </div>
          ) : (
            filtered.map((rec) => {
              const s = rec.skill;
              const score = rec.latestEvaluation?.metrics.compositeScore;
              const isSelected = selectedId === s.id;
              const isCompared = compareIds.includes(s.id);
              return (
                <article
                  key={s.id}
                  className={`sf-panel rounded-xl p-4 flex flex-col justify-between gap-3 transition ${
                    isSelected
                      ? "border-amber-500 ring-1 ring-amber-500/40"
                      : "hover:border-slate-500/60"
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => setSelectedId(s.id)}
                          className="text-left font-semibold text-sm hover:text-amber-400 transition"
                        >
                          {s.name}
                        </button>
                        <div className="font-mono text-[11px] sf-muted">
                          {s.id}@{s.version}
                        </div>
                      </div>
                      {score !== undefined && (
                        <div className="text-right shrink-0">
                          <div className="font-mono text-sm font-bold text-emerald-400">
                            {score.toFixed(1)}
                          </div>
                          <div className="text-[10px] sf-muted uppercase">Score</div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <CategoryPill category={s.category} />
                      <RiskBadge risk={s.permissions.riskClass} />
                      {s.isDemoFixture && <DemoBadge />}
                    </div>

                    <p className="text-xs sf-muted leading-relaxed line-clamp-2">{s.description}</p>
                  </div>

                  <div className="pt-2 border-t sf-border flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 font-mono sf-muted">
                      <span>{s.tests.length} tests</span>
                      <span>•</span>
                      <span>{s.dependencies.length} deps</span>
                      <span>•</span>
                      <span>v×{rec.versionCount}</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleCompare(s.id)}
                        className={`px-2 py-1 rounded border transition flex items-center gap-1 ${
                          isCompared
                            ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/50"
                            : "sf-panel-2 sf-muted hover:text-white"
                        }`}
                      >
                        {isCompared && <Check className="w-3 h-3" />}
                        Compare
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedId(s.id)}
                        className="px-2 py-1 rounded sf-panel-2 hover:border-amber-500/50"
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() => setExportSkill(s)}
                        className="px-2 py-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25"
                      >
                        Export
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {/* Selected Skill Detail Panel */}
        {selectedRecord && (
          <aside className="xl:col-span-5 sf-panel rounded-xl p-5 space-y-4 sticky top-28">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-semibold">{selectedRecord.skill.name}</h3>
                  {selectedRecord.skill.isDemoFixture && <DemoBadge />}
                </div>
                <p className="font-mono text-xs text-amber-400">
                  {selectedRecord.skill.id}@{selectedRecord.skill.version} •{" "}
                  {selectedRecord.skill.license}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close skill inspector"
                className="p-1 rounded hover:bg-slate-500/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs sf-muted">{selectedRecord.skill.instructions.summary}</p>

            {selectedRecord.latestEvaluation && (
              <div className="grid grid-cols-4 gap-2 sf-inset rounded-lg p-3 text-center">
                <div>
                  <div className="font-mono text-sm font-bold text-emerald-400">
                    {selectedRecord.latestEvaluation.metrics.passRate}%
                  </div>
                  <div className="text-[10px] sf-muted">Pass Rate</div>
                </div>
                <div>
                  <div className="font-mono text-sm font-bold">
                    {selectedRecord.latestEvaluation.metrics.correctness}
                  </div>
                  <div className="text-[10px] sf-muted">Correct</div>
                </div>
                <div>
                  <div className="font-mono text-sm font-bold text-cyan-400">
                    {selectedRecord.latestEvaluation.metrics.safety}
                  </div>
                  <div className="text-[10px] sf-muted">Safety</div>
                </div>
                <div>
                  <div className="font-mono text-sm font-bold text-amber-400">
                    {selectedRecord.latestEvaluation.metrics.reliability}
                  </div>
                  <div className="text-[10px] sf-muted">Reliable</div>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-amber-400" />
                Permissions & Tool Contract
              </div>
              <div className="sf-inset rounded-lg p-3 text-xs font-mono space-y-1">
                <div>
                  filesystem:{" "}
                  <span className="text-amber-300">
                    {selectedRecord.skill.permissions.filesystem}
                  </span>{" "}
                  ({selectedRecord.skill.permissions.filesystemPaths.join(", ") || "none"})
                </div>
                <div>
                  network:{" "}
                  <span className="text-amber-300">{selectedRecord.skill.permissions.network}</span>{" "}
                  ({selectedRecord.skill.permissions.networkHosts.join(", ") || "none"})
                </div>
                <div>
                  subprocess:{" "}
                  <span className="text-amber-300">
                    {selectedRecord.skill.permissions.subprocess}
                  </span>{" "}
                  ({selectedRecord.skill.permissions.subprocessAllowlist.join(", ") || "none"})
                </div>
                <div>
                  tools:{" "}
                  {selectedRecord.skill.requiredTools.map((t) => t.name).join(", ") || "none"}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold">Instructions Preview</div>
              <pre className="sf-inset rounded-lg p-3 text-[11px] font-mono max-h-48 overflow-auto whitespace-pre-wrap leading-relaxed">
                {selectedRecord.skill.instructions.markdown}
              </pre>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenStudio(selectedRecord.skill)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1.5"
              >
                <Code2 className="w-3.5 h-3.5" />
                Edit in Studio
              </button>
              <button
                type="button"
                onClick={() => onRunEval(selectedRecord.skill.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-cyan-500/50 flex items-center gap-1.5"
              >
                <FlaskConical className="w-3.5 h-3.5 text-cyan-400" />
                Evaluate in Lab
              </button>
              <button
                type="button"
                onClick={() => setExportSkill(selectedRecord.skill)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50 flex items-center gap-1.5"
              >
                <Package className="w-3.5 h-3.5 text-amber-400" />
                Pack & Export
              </button>
            </div>
          </aside>
        )}
      </div>

      {/* Side-by-Side Comparison Modal */}
      {showCompare && comparedRecords.length === 2 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Compare two skills"
        >
          <div className="sf-panel w-full max-w-4xl rounded-xl p-5 space-y-4 max-h-[88vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b sf-border pb-3">
              <h3 className="text-base font-semibold flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                Side-by-Side Skill Comparison
              </h3>
              <button
                type="button"
                onClick={() => setShowCompare(false)}
                className="p-1 rounded hover:bg-slate-500/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {comparedRecords.map((rec) => (
                <div key={rec.skill.id} className="sf-panel-2 rounded-lg p-4 space-y-3">
                  <div>
                    <div className="font-semibold text-sm">{rec.skill.name}</div>
                    <div className="font-mono text-amber-400">
                      {rec.skill.id}@{rec.skill.version}
                    </div>
                  </div>
                  <div className="flex gap-1.5 flex-wrap">
                    <CategoryPill category={rec.skill.category} />
                    <RiskBadge risk={rec.skill.permissions.riskClass} />
                  </div>
                  <div className="sf-inset rounded p-2.5 font-mono space-y-1">
                    <div>
                      Composite: {rec.latestEvaluation?.metrics.compositeScore.toFixed(1) ?? "n/a"}
                    </div>
                    <div>
                      Safety: {rec.latestEvaluation?.metrics.safety ?? "n/a"} | Reliable:{" "}
                      {rec.latestEvaluation?.metrics.reliability ?? "n/a"}
                    </div>
                    <div>
                      FS: {rec.skill.permissions.filesystem} | Net: {rec.skill.permissions.network}{" "}
                      | Subprocess: {rec.skill.permissions.subprocess}
                    </div>
                    <div>Tools: {rec.skill.requiredTools.map((t) => t.name).join(", ")}</div>
                    <div>
                      Deps: {rec.skill.dependencies.map((d) => d.skillId).join(", ") || "none"}
                    </div>
                    <div>Tests: {rec.skill.tests.length}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {showSbom && sbom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace Software Bill of Materials"
        >
          <div className="sf-panel w-full max-w-3xl rounded-xl shadow-2xl overflow-hidden max-h-[88vh] flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b sf-border">
              <div>
                <h3 className="text-sm font-semibold">
                  Workspace SBOM —{" "}
                  <span className="font-mono text-amber-400">{sbom.workspaceId}</span>
                </h3>
                <p className="text-xs sf-muted font-mono">
                  {sbom.sbomFormat} • {sbom.totalSkills} skills • DAG healthy=
                  {String(sbom.healthyDag)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([JSON.stringify(sbom, null, 2)], {
                      type: "application/json",
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `${sbom.workspaceId}.skillforge-sbom.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="px-2.5 py-1 rounded text-xs font-medium sf-panel-2 hover:border-amber-500/50 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download SBOM
                </button>
                <button
                  type="button"
                  onClick={() => setShowSbom(false)}
                  aria-label="Close SBOM modal"
                  className="p-1.5 rounded-lg hover:bg-slate-500/15"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono">
                {Object.entries(sbom.riskSummary).map(([tier, cnt]) => (
                  <div key={tier} className="sf-inset rounded-lg p-2.5">
                    <div className="sf-muted uppercase text-[10px]">{tier} risk</div>
                    <div className="text-base font-bold">{cnt}</div>
                  </div>
                ))}
              </div>
              <div className="sf-inset rounded-lg p-3 space-y-1 font-mono text-[11px]">
                <div className="sf-muted">
                  Licenses:{" "}
                  {Object.entries(sbom.licenses)
                    .map(([lic, cnt]) => `${lic}=${cnt}`)
                    .join(", ") || "none"}
                </div>
                <div className="sf-muted">
                  External Tools ({sbom.externalTools.length}):{" "}
                  {sbom.externalTools.join(", ") || "none"}
                </div>
              </div>
              <pre className="sf-inset rounded-lg p-3 text-[11px] font-mono max-h-64 overflow-auto">
                {JSON.stringify(sbom.components, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}

      {exportSkill && <ExportModal skill={exportSkill} onClose={() => setExportSkill(null)} />}
    </div>
  );
}
