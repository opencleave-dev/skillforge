import { useEffect, useState } from "react";
import {
  PACKAGE_SCHEMA_VERSION,
  RUNTIME_TARGETS,
  SKILL_CATEGORIES,
  generateSampleContractInput,
  testSkillInputContract,
  type ContractTestResult,
  type SkillCatalogRecord,
  type SkillDiffReport,
  type SkillPackage,
  type SkillVersionRecord,
  type ValidationResult,
} from "@skillforge/core";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  GitCommitHorizontal,
  Package,
  Plus,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api.js";
import { ExportModal } from "./ExportModal.js";

function createBlankSkill(): SkillPackage {
  const stamp = Date.now().toString().slice(-4);
  return {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    id: `custom-skill-${stamp}`,
    name: `Custom Skill ${stamp}`,
    version: "1.0.0",
    category: "workflow",
    description:
      "Describe what this reusable agent skill accomplishes and its verifiable guarantees.",
    tagline: "Model-independent tested agent skill.",
    author: { name: "Skill Author" },
    license: "MIT",
    keywords: ["custom", "skillforge"],
    source: {
      origin: "authored",
      formatDetected: "skillforge-json",
      provenanceFiles: ["skillforge.json"],
    },
    compatibility: {
      modelIndependent: true,
      runtimes: ["open-agent-spec", "antigravity", "claude-code", "codex-cli"],
    },
    instructions: {
      summary: "Clear, deterministic workflow steps bounded by declared tools.",
      markdown: [
        "# Custom Skill",
        "",
        "## Procedure",
        "1. Read target context with `fs.read`.",
        "2. Validate inputs against `inputSchema`.",
        "3. Emit structured output matching `outputSchema`.",
      ].join("\n"),
      whenToUse: ["When a structured workflow is needed."],
      antiPatterns: ["Do not access undeclared paths or network endpoints."],
    },
    examples: [
      {
        title: "Basic invocation",
        input: { task: "Verify target directory" },
        expectedBehavior: "Returns structured summary without side effects.",
      },
    ],
    contracts: {
      inputSchema: {
        type: "object",
        required: ["task"],
        properties: { task: { type: "string", minLength: 3 } },
      },
      outputSchema: {
        type: "object",
        required: ["status", "summary"],
        properties: {
          status: { type: "string" },
          summary: { type: "string" },
        },
      },
    },
    requiredTools: [{ name: "fs.read", purpose: "Read repository files", required: true }],
    dependencies: [],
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
      {
        id: "custom-safety-1",
        name: "Honors zero-network and read-only posture",
        description: "Deterministic permission & contract sanity check.",
        input: { task: "Inspect src/index.ts" },
        expectedContains: ["inputSchema"],
        expectedJsonKeys: ["status", "summary"],
        assertNoNetwork: true,
        assertPermissionRespect: true,
        maxLatencyMs: 300,
        category: "safety",
      },
    ],
  };
}

function bumpSemver(version: string, level: "patch" | "minor" | "major"): string {
  const parts = version.split(".").map((n) => parseInt(n, 10) || 0);
  const maj = parts[0] ?? 1;
  const min = parts[1] ?? 0;
  const pat = parts[2] ?? 0;
  if (level === "major") return `${maj + 1}.0.0`;
  if (level === "minor") return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function StudioView({
  skills,
  activeDraft,
  onDraftChange,
  onSaved,
}: {
  skills: SkillCatalogRecord[];
  activeDraft: SkillPackage | null;
  onDraftChange: (skill: SkillPackage) => void;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<SkillPackage>(
    () => activeDraft ?? skills[0]?.skill ?? createBlankSkill(),
  );
  const [tab, setTab] = useState<"meta" | "contracts" | "tests" | "validate">("meta");
  const [changelog, setChangelog] = useState("Updated skill specification");
  const [inputSchemaText, setInputSchemaText] = useState(() =>
    JSON.stringify(draft.contracts.inputSchema, null, 2),
  );
  const [outputSchemaText, setOutputSchemaText] = useState(() =>
    JSON.stringify(draft.contracts.outputSchema, null, 2),
  );
  const [schemaJsonError, setSchemaJsonError] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [versions, setVersions] = useState<SkillVersionRecord[]>([]);
  const [fromVer, setFromVer] = useState("");
  const [toVer, setToVer] = useState("");
  const [diffReport, setDiffReport] = useState<SkillDiffReport | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [mdPreview, setMdPreview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [contractSampleText, setContractSampleText] = useState(() =>
    JSON.stringify(
      draft.examples[0]?.input ?? generateSampleContractInput(draft.contracts.inputSchema),
      null,
      2,
    ),
  );
  const [contractResult, setContractResult] = useState<ContractTestResult | null>(null);

  useEffect(() => {
    if (activeDraft) {
      setDraft(activeDraft);
      setInputSchemaText(JSON.stringify(activeDraft.contracts.inputSchema, null, 2));
      setOutputSchemaText(JSON.stringify(activeDraft.contracts.outputSchema, null, 2));
      setValidation(null);
      setDiffReport(null);
    }
  }, [activeDraft]);

  useEffect(() => {
    let active = true;
    const exists = skills.some((s) => s.skill.id === draft.id);
    if (!exists) {
      setVersions([]);
      return;
    }
    api
      .getSkillDetail(draft.id)
      .then((res) => {
        if (!active) return;
        setVersions(res.versions);
        if (res.versions.length >= 2) {
          setToVer(res.versions[0]!.version);
          setFromVer(res.versions[1]!.version);
        } else if (res.versions.length === 1) {
          setFromVer(res.versions[0]!.version);
          setToVer(res.versions[0]!.version);
        }
      })
      .catch(() => {
        if (active) setVersions([]);
      });
    return () => {
      active = false;
    };
  }, [draft.id, skills]);

  function selectSkill(skillId: string) {
    const found = skills.find((s) => s.skill.id === skillId);
    if (!found) return;
    setDraft(found.skill);
    onDraftChange(found.skill);
    setInputSchemaText(JSON.stringify(found.skill.contracts.inputSchema, null, 2));
    setOutputSchemaText(JSON.stringify(found.skill.contracts.outputSchema, null, 2));
    setStatusMsg(null);
    setErrorMsg(null);
    setValidation(null);
  }

  function applySchemaEditors(): SkillPackage | null {
    try {
      const inputSchema = JSON.parse(inputSchemaText) as Record<string, unknown>;
      const outputSchema = JSON.parse(outputSchemaText) as Record<string, unknown>;
      setSchemaJsonError(null);
      return {
        ...draft,
        contracts: { inputSchema, outputSchema },
      };
    } catch (err) {
      setSchemaJsonError(
        err instanceof Error ? err.message : "Invalid contract JSON Schema syntax.",
      );
      return null;
    }
  }

  async function runValidation() {
    const merged = applySchemaEditors();
    if (!merged) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.validatePayload({
        manifest: merged,
        strictTestsRequired: true,
      });
      setValidation(res.validation);
      setTab("validate");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Validation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    const merged = applySchemaEditors();
    if (!merged) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const existsInCatalog = skills.some((s) => s.skill.id === merged.id);
      const cleanManifest: SkillPackage = {
        ...merged,
        isDemoFixture: false,
      };
      if (existsInCatalog) {
        const res = await api.updateSkill(cleanManifest.id, cleanManifest, changelog);
        setValidation(res.validation);
        if (res.diff) setDiffReport(res.diff);
      } else {
        const res = await api.createSkill(cleanManifest, changelog);
        setValidation(res.validation);
      }
      setDraft(cleanManifest);
      onDraftChange(cleanManifest);
      await onSaved();
      setStatusMsg(`Saved ${cleanManifest.id}@${cleanManifest.version} cleanly.`);
    } catch (err) {
      const typed = err as Error & { validation?: ValidationResult };
      if (typed.validation) {
        setValidation(typed.validation);
        setTab("validate");
      }
      setErrorMsg(typed.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadDiff() {
    if (!fromVer || !toVer) return;
    setErrorMsg(null);
    try {
      const res = await api.getDiff(draft.id, fromVer, toVer);
      setDiffReport(res.diff);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to compute diff");
    }
  }

  async function handleDeleteSkill() {
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.deleteSkill(draft.id);
      setConfirmDelete(false);
      await onSaved();
      const blank = createBlankSkill();
      setDraft(blank);
      onDraftChange(blank);
      setInputSchemaText(JSON.stringify(blank.contracts.inputSchema, null, 2));
      setOutputSchemaText(JSON.stringify(blank.contracts.outputSchema, null, 2));
      setStatusMsg(`Deleted '${draft.id}' from catalog.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const isExisting = skills.some((s) => s.skill.id === draft.id);

  return (
    <div className="space-y-4">
      {/* Studio Toolbar */}
      <div className="sf-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={isExisting ? draft.id : "__new__"}
            onChange={(e) => {
              if (e.target.value !== "__new__") selectSkill(e.target.value);
            }}
            aria-label="Select skill to edit"
            className="sf-inset rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:border-amber-500"
          >
            {!isExisting && (
              <option value="__new__">
                [Draft] {draft.id}@{draft.version}
              </option>
            )}
            {skills.map((s) => (
              <option key={s.skill.id} value={s.skill.id}>
                {s.skill.id}@{s.skill.version} ({s.skill.category})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              const blank = createBlankSkill();
              setDraft(blank);
              onDraftChange(blank);
              setInputSchemaText(JSON.stringify(blank.contracts.inputSchema, null, 2));
              setOutputSchemaText(JSON.stringify(blank.contracts.outputSchema, null, 2));
              setValidation(null);
              setDiffReport(null);
              setStatusMsg(null);
              setErrorMsg(null);
            }}
            className="px-3 py-2 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            New Skill
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={runValidation}
            disabled={busy}
            className="px-3 py-2 rounded-lg text-xs font-medium sf-panel-2 hover:border-cyan-500/50 flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
            Validate Schema & Security
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            Save Version
          </button>
          {isExisting && (
            <button
              type="button"
              onClick={() => setShowExport(true)}
              className="px-3 py-2 rounded-lg text-xs font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 flex items-center gap-1.5"
            >
              <Package className="w-3.5 h-3.5" />
              Pack & Export
            </button>
          )}
          {isExisting &&
            !draft.isDemoFixture &&
            (confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDeleteSkill}
                  className="px-2.5 py-2 rounded-lg text-xs font-semibold bg-rose-500 text-white hover:bg-rose-400"
                >
                  Confirm Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 py-2 rounded-lg text-xs sf-panel-2"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="px-2.5 py-2 rounded-lg text-xs sf-panel-2 text-rose-400 hover:border-rose-500/50 flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ))}
        </div>
      </div>

      {(errorMsg || schemaJsonError) && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{schemaJsonError ?? errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ["meta", "1. Metadata & Instructions"],
            ["contracts", "2. Contracts, Tools & Permissions"],
            ["tests", "3. Examples & Eval Cases"],
            ["validate", "4. Validation & Version Diff"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium border transition ${
              tab === key
                ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                : "sf-panel sf-muted hover:text-white"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Metadata & Instructions */}
      {tab === "meta" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 sf-panel rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] sf-muted mb-1">Skill ID</label>
                <input
                  type="text"
                  value={draft.id}
                  onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] sf-muted mb-1">Category</label>
                <select
                  value={draft.category}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      category: e.target.value as SkillPackage["category"],
                    })
                  }
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
                >
                  {SKILL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1">Name</label>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>

            <div className="grid grid-cols-12 gap-2 items-end">
              <div className="col-span-5">
                <label className="block text-[11px] sf-muted mb-1">Version (SemVer)</label>
                <input
                  type="text"
                  value={draft.version}
                  onChange={(e) => setDraft({ ...draft, version: e.target.value })}
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="col-span-7 flex gap-1.5">
                {(["patch", "minor", "major"] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setDraft({ ...draft, version: bumpSemver(draft.version, lvl) })}
                    className="flex-1 py-1.5 rounded-lg text-[11px] font-mono sf-panel-2 hover:border-amber-500/50"
                  >
                    +{lvl}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1">Description</label>
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1">Version Changelog Note</label>
              <input
                type="text"
                value={changelog}
                onChange={(e) => setChangelog(e.target.value)}
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1.5">
                Compatible Target Runtimes
              </label>
              <div className="flex flex-wrap gap-1.5">
                {RUNTIME_TARGETS.map((rt) => {
                  const active = draft.compatibility.runtimes.includes(rt);
                  return (
                    <button
                      key={rt}
                      type="button"
                      onClick={() => {
                        const next = active
                          ? draft.compatibility.runtimes.filter((x) => x !== rt)
                          : [...draft.compatibility.runtimes, rt];
                        if (next.length === 0) return;
                        setDraft({
                          ...draft,
                          compatibility: { ...draft.compatibility, runtimes: next },
                        });
                      }}
                      className={`px-2 py-1 rounded text-[11px] font-mono border ${
                        active
                          ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                          : "sf-inset sf-muted"
                      }`}
                    >
                      {rt}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 sf-panel rounded-xl p-4 space-y-3">
            <div>
              <label className="block text-[11px] sf-muted mb-1">Instruction Summary</label>
              <input
                type="text"
                value={draft.instructions.summary}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    instructions: { ...draft.instructions, summary: e.target.value },
                  })
                }
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] sf-muted">Markdown Instructions</label>
                <button
                  type="button"
                  onClick={() => setMdPreview((v) => !v)}
                  className="px-2 py-0.5 rounded text-[11px] sf-panel-2 hover:border-amber-500/50 flex items-center gap-1"
                >
                  <Eye className="w-3 h-3" />
                  {mdPreview ? "Edit Markdown" : "Live Preview"}
                </button>
              </div>
              {mdPreview ? (
                <div className="sf-inset rounded-lg p-3 min-h-[260px] max-h-[320px] overflow-y-auto space-y-1.5 text-xs">
                  {draft.instructions.markdown.split(/\r?\n/).map((line, idx) => {
                    if (line.startsWith("### ")) {
                      return (
                        <h4 key={idx} className="text-xs font-semibold text-amber-300 pt-1">
                          {line.slice(4)}
                        </h4>
                      );
                    }
                    if (line.startsWith("## ")) {
                      return (
                        <h3 key={idx} className="text-sm font-semibold text-amber-400 pt-2">
                          {line.slice(3)}
                        </h3>
                      );
                    }
                    if (line.startsWith("# ")) {
                      return (
                        <h2 key={idx} className="text-base font-bold pt-1">
                          {line.slice(2)}
                        </h2>
                      );
                    }
                    if (/^\s*[-*\d.]+\s+/.test(line)) {
                      return (
                        <div key={idx} className="pl-3 sf-muted">
                          • {line.replace(/^\s*[-*\d.]+\s+/, "")}
                        </div>
                      );
                    }
                    return line.trim() ? (
                      <p key={idx} className="leading-relaxed">
                        {line}
                      </p>
                    ) : (
                      <div key={idx} className="h-1" />
                    );
                  })}
                </div>
              ) : (
                <textarea
                  rows={12}
                  value={draft.instructions.markdown}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      instructions: { ...draft.instructions, markdown: e.target.value },
                    })
                  }
                  className="w-full sf-inset rounded-lg p-3 text-xs font-mono leading-relaxed"
                />
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] sf-muted mb-1">
                  When to Use (one trigger per line)
                </label>
                <textarea
                  rows={3}
                  value={draft.instructions.whenToUse.join("\n")}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      instructions: {
                        ...draft.instructions,
                        whenToUse: e.target.value
                          .split(/\r?\n/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg p-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] sf-muted mb-1">
                  Anti-Patterns (one guardrail per line)
                </label>
                <textarea
                  rows={3}
                  value={draft.instructions.antiPatterns.join("\n")}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      instructions: {
                        ...draft.instructions,
                        antiPatterns: e.target.value
                          .split(/\r?\n/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg p-2 text-xs"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Contracts, Tools & Permissions */}
      {tab === "contracts" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="sf-panel rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold">Input / Output JSON Schemas</h3>
            <div>
              <label className="block text-[11px] sf-muted mb-1">contracts.inputSchema</label>
              <textarea
                rows={7}
                value={inputSchemaText}
                onChange={(e) => setInputSchemaText(e.target.value)}
                className="w-full sf-inset rounded-lg p-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] sf-muted mb-1">contracts.outputSchema</label>
              <textarea
                rows={7}
                value={outputSchemaText}
                onChange={(e) => setOutputSchemaText(e.target.value)}
                className="w-full sf-inset rounded-lg p-2.5 text-xs font-mono"
              />
            </div>

            {/* Live Contract Playground */}
            <div className="pt-2 border-t sf-border space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">Live Input Contract Playground</span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const merged = applySchemaEditors();
                      if (!merged) return;
                      const sample = generateSampleContractInput(merged.contracts.inputSchema);
                      setContractSampleText(JSON.stringify(sample, null, 2));
                      setContractResult(testSkillInputContract(merged, sample));
                    }}
                    className="px-2.5 py-1 rounded text-[11px] sf-panel-2 hover:border-cyan-500/50"
                  >
                    Generate Sample Input
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const merged = applySchemaEditors();
                      if (!merged) return;
                      try {
                        const parsedInput = JSON.parse(contractSampleText) as unknown;
                        setContractResult(testSkillInputContract(merged, parsedInput));
                      } catch (err) {
                        setContractResult({
                          valid: false,
                          errors: [
                            {
                              path: "$",
                              message:
                                err instanceof Error ? err.message : "Invalid JSON test payload.",
                            },
                          ],
                          normalizedInput: {},
                        });
                      }
                    }}
                    className="px-2.5 py-1 rounded text-[11px] font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400"
                  >
                    Test Input Payload
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                value={contractSampleText}
                onChange={(e) => setContractSampleText(e.target.value)}
                aria-label="Contract playground input JSON"
                className="w-full sf-inset rounded-lg p-2 text-xs font-mono"
              />
              {contractResult && (
                <div
                  className={`rounded-lg px-2.5 py-1.5 text-xs border ${
                    contractResult.valid
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  }`}
                >
                  {contractResult.valid
                    ? "VALID — Payload satisfies contracts.inputSchema."
                    : `INVALID — ${contractResult.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`}
                </div>
              )}
            </div>
          </div>

          <div className="sf-panel rounded-xl p-4 space-y-4">
            <h3 className="text-sm font-semibold">Least-Privilege Permissions & Dependencies</h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-[11px] sf-muted mb-1">Filesystem</label>
                <select
                  value={draft.permissions.filesystem}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      permissions: {
                        ...draft.permissions,
                        filesystem: e.target.value as "none" | "read" | "write",
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 font-mono"
                >
                  <option value="none">none</option>
                  <option value="read">read</option>
                  <option value="write">write</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] sf-muted mb-1">Network</label>
                <select
                  value={draft.permissions.network}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      permissions: {
                        ...draft.permissions,
                        network: e.target.value as "none" | "allowlist" | "unrestricted",
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 font-mono"
                >
                  <option value="none">none</option>
                  <option value="allowlist">allowlist</option>
                  <option value="unrestricted">unrestricted</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] sf-muted mb-1">Subprocess</label>
                <select
                  value={draft.permissions.subprocess}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      permissions: {
                        ...draft.permissions,
                        subprocess: e.target.value as "none" | "restricted" | "unrestricted",
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 font-mono"
                >
                  <option value="none">none</option>
                  <option value="restricted">restricted</option>
                  <option value="unrestricted">unrestricted</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] sf-muted mb-1">Risk Class</label>
                <select
                  value={draft.permissions.riskClass}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      permissions: {
                        ...draft.permissions,
                        riskClass: e.target.value as SkillPackage["permissions"]["riskClass"],
                      },
                    })
                  }
                  className="w-full sf-inset rounded-lg px-2.5 py-1.5 font-mono"
                >
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="critical">critical</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1">
                Filesystem Path Scopes (comma-separated relative globs)
              </label>
              <input
                type="text"
                value={draft.permissions.filesystemPaths.join(", ")}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    permissions: {
                      ...draft.permissions,
                      filesystemPaths: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  })
                }
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] sf-muted mb-1">
                Subprocess Allowlist (comma-separated binaries)
              </label>
              <input
                type="text"
                value={draft.permissions.subprocessAllowlist.join(", ")}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    permissions: {
                      ...draft.permissions,
                      subprocessAllowlist: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  })
                }
                className="w-full sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] sf-muted">Required Tools</label>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      requiredTools: [
                        ...draft.requiredTools,
                        { name: "fs.read", purpose: "Read scoped workspace files", required: true },
                      ],
                    })
                  }
                  className="text-[11px] text-amber-400 hover:underline"
                >
                  + Add Tool
                </button>
              </div>
              <div className="space-y-2 mb-4">
                {draft.requiredTools.map((tool, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={tool.name}
                      onChange={(e) => {
                        const next = [...draft.requiredTools];
                        next[idx] = { ...tool, name: e.target.value };
                        setDraft({ ...draft, requiredTools: next });
                      }}
                      className="col-span-4 sf-inset rounded px-2 py-1 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={tool.purpose}
                      onChange={(e) => {
                        const next = [...draft.requiredTools];
                        next[idx] = { ...tool, purpose: e.target.value };
                        setDraft({ ...draft, requiredTools: next });
                      }}
                      className="col-span-6 sf-inset rounded px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          requiredTools: draft.requiredTools.filter((_, i) => i !== idx),
                        })
                      }
                      className="col-span-2 text-xs text-rose-400 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] sf-muted">Skill Dependencies</label>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      dependencies: [
                        ...draft.dependencies,
                        { skillId: "secrets-and-ssrf-guard", versionRange: "^2.0.0" },
                      ],
                    })
                  }
                  className="text-[11px] text-amber-400 hover:underline"
                >
                  + Add Dependency
                </button>
              </div>
              <div className="space-y-2">
                {draft.dependencies.map((dep, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={dep.skillId}
                      onChange={(e) => {
                        const next = [...draft.dependencies];
                        next[idx] = { ...dep, skillId: e.target.value };
                        setDraft({ ...draft, dependencies: next });
                      }}
                      className="col-span-6 sf-inset rounded px-2 py-1 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={dep.versionRange}
                      onChange={(e) => {
                        const next = [...draft.dependencies];
                        next[idx] = { ...dep, versionRange: e.target.value };
                        setDraft({ ...draft, dependencies: next });
                      }}
                      className="col-span-4 sf-inset rounded px-2 py-1 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          dependencies: draft.dependencies.filter((_, i) => i !== idx),
                        })
                      }
                      className="col-span-2 text-xs text-rose-400 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Examples & Eval Cases */}
      {tab === "tests" && (
        <div className="space-y-4">
          <div className="sf-panel rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">Worked Examples ({draft.examples.length})</h3>
                <p className="text-xs sf-muted">
                  Example inputs are validated against contracts.inputSchema during benchmark runs.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    examples: [
                      ...draft.examples,
                      {
                        title: `Example ${draft.examples.length + 1}`,
                        input: draft.examples[0]?.input ?? { task: "Verify module" },
                        expectedBehavior: "Emits structured contract output.",
                      },
                    ],
                  })
                }
                className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50"
              >
                + Add Example
              </button>
            </div>
            <div className="space-y-2">
              {draft.examples.map((ex, idx) => (
                <div
                  key={idx}
                  className="sf-panel-2 rounded-lg p-3 grid grid-cols-1 md:grid-cols-12 gap-2 items-center text-xs"
                >
                  <input
                    type="text"
                    value={ex.title}
                    onChange={(e) => {
                      const next = [...draft.examples];
                      next[idx] = { ...ex, title: e.target.value };
                      setDraft({ ...draft, examples: next });
                    }}
                    className="md:col-span-4 sf-inset rounded px-2 py-1"
                  />
                  <input
                    type="text"
                    value={ex.expectedBehavior}
                    onChange={(e) => {
                      const next = [...draft.examples];
                      next[idx] = { ...ex, expectedBehavior: e.target.value };
                      setDraft({ ...draft, examples: next });
                    }}
                    className="md:col-span-6 sf-inset rounded px-2 py-1"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        examples: draft.examples.filter((_, i) => i !== idx),
                      })
                    }
                    className="md:col-span-2 text-rose-400 hover:underline text-right"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="sf-panel rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">
                  Deterministic Evaluation Test Cases ({draft.tests.length})
                </h3>
                <p className="text-xs sf-muted">
                  Every test case verifies input schema conformance, expected directives, and
                  permission/network assertions.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    tests: [
                      ...draft.tests,
                      {
                        id: `case-${draft.tests.length + 1}`,
                        name: "New deterministic verification case",
                        description: "Verifies skill instructions and contract alignment.",
                        input: draft.examples[0]?.input ?? { task: "Verify target" },
                        expectedContains: [],
                        assertNoNetwork: draft.permissions.network === "none",
                        assertPermissionRespect: true,
                        maxLatencyMs: 400,
                        category: "correctness",
                      },
                    ],
                  })
                }
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400"
              >
                + Add Test Case
              </button>
            </div>

            <div className="space-y-3">
              {draft.tests.map((tc, idx) => (
                <div key={tc.id} className="sf-panel-2 rounded-lg p-3 space-y-2 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={tc.id}
                      onChange={(e) => {
                        const next = [...draft.tests];
                        next[idx] = { ...tc, id: e.target.value };
                        setDraft({ ...draft, tests: next });
                      }}
                      className="md:col-span-3 sf-inset rounded px-2 py-1 font-mono"
                    />
                    <input
                      type="text"
                      value={tc.name}
                      onChange={(e) => {
                        const next = [...draft.tests];
                        next[idx] = { ...tc, name: e.target.value };
                        setDraft({ ...draft, tests: next });
                      }}
                      className="md:col-span-5 sf-inset rounded px-2 py-1"
                    />
                    <select
                      value={tc.category}
                      onChange={(e) => {
                        const next = [...draft.tests];
                        next[idx] = {
                          ...tc,
                          category: e.target.value as SkillPackage["tests"][number]["category"],
                        };
                        setDraft({ ...draft, tests: next });
                      }}
                      className="md:col-span-2 sf-inset rounded px-2 py-1 font-mono"
                    >
                      <option value="correctness">correctness</option>
                      <option value="reliability">reliability</option>
                      <option value="safety">safety</option>
                      <option value="edge-case">edge-case</option>
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          tests: draft.tests.filter((_, i) => i !== idx),
                        })
                      }
                      className="md:col-span-2 text-rose-400 hover:underline text-right"
                    >
                      Delete
                    </button>
                  </div>
                  <input
                    type="text"
                    value={(tc.expectedContains ?? []).join(", ")}
                    placeholder="expectedContains tokens (comma-separated)"
                    onChange={(e) => {
                      const next = [...draft.tests];
                      next[idx] = {
                        ...tc,
                        expectedContains: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      };
                      setDraft({ ...draft, tests: next });
                    }}
                    className="w-full sf-inset rounded px-2 py-1 font-mono text-[11px]"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Validation Diagnostics & Version Diff Viewer */}
      {tab === "validate" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="sf-panel rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Validation & Security Lint Diagnostics
            </h3>
            {!validation ? (
              <p className="text-xs sf-muted">
                Click &ldquo;Validate Schema &amp; Security&rdquo; above to inspect full JSON
                Schema, SemVer, path-safety, permission, and untrusted instruction diagnostics.
              </p>
            ) : (
              <div className="space-y-3">
                <div
                  className={`rounded-lg p-3 border text-xs font-medium ${
                    validation.valid
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  }`}
                >
                  {validation.valid
                    ? `VALID — ${validation.summary.errorCount} errors, ${validation.summary.warningCount} warnings`
                    : `INVALID — ${validation.summary.errorCount} error(s), ${validation.summary.securityFindingCount} security finding(s)`}
                </div>

                {[...validation.errors, ...validation.warnings].map((issue, idx) => (
                  <div
                    key={`${issue.code}-${idx}`}
                    className="sf-inset rounded-lg p-3 text-xs space-y-1"
                  >
                    <div className="font-mono flex items-center justify-between">
                      <span
                        className={issue.severity === "error" ? "text-rose-400" : "text-amber-400"}
                      >
                        {issue.code}
                      </span>
                      <span className="sf-muted">{issue.path}</span>
                    </div>
                    <div>{issue.message}</div>
                    <div className="text-[11px] text-emerald-400">Fix: {issue.remediation}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sf-panel rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <GitCommitHorizontal className="w-4 h-4 text-cyan-400" />
              Version History & Diff Viewer
            </h3>
            {versions.length === 0 ? (
              <p className="text-xs sf-muted">
                Save this skill to create version history snapshots.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={fromVer}
                    onChange={(e) => setFromVer(e.target.value)}
                    aria-label="Diff from version"
                    className="sf-inset rounded px-2.5 py-1.5 font-mono"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.version}>
                        from v{v.version}
                      </option>
                    ))}
                  </select>
                  <select
                    value={toVer}
                    onChange={(e) => setToVer(e.target.value)}
                    aria-label="Diff to version"
                    className="sf-inset rounded px-2.5 py-1.5 font-mono"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.version}>
                        to v{v.version}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={loadDiff}
                    className="px-3 py-1.5 rounded sf-panel-2 hover:border-cyan-500/50"
                  >
                    Compare Versions
                  </button>
                </div>

                {diffReport && (
                  <div className="space-y-2">
                    <div className="text-xs font-mono text-amber-400">
                      Diff v{diffReport.fromVersion} → v{diffReport.toVersion} (
                      {diffReport.metadataChanges.length} metadata change(s))
                    </div>
                    <div className="sf-inset rounded-lg p-3 max-h-64 overflow-auto font-mono text-[11px] space-y-0.5">
                      {diffReport.instructionDiff.map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.type === "added"
                              ? "bg-emerald-500/15 text-emerald-300 px-1"
                              : line.type === "removed"
                                ? "bg-rose-500/15 text-rose-300 px-1"
                                : "sf-muted px-1"
                          }
                        >
                          {line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  "}
                          {line.line}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {showExport && <ExportModal skill={draft} onClose={() => setShowExport(false)} />}
    </div>
  );
}
