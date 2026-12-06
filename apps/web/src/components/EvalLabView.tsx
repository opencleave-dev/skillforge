import { useEffect, useState } from "react";
import type {
  BenchmarkSuite,
  EvaluationRegressionReport,
  EvaluationReport,
  EvaluationTrendPoint,
  ModelAdapterInfo,
  PolicyEvaluationResult,
  PolicyProfileId,
  SandboxStatus,
  SkillCatalogRecord,
} from "@skillforge/core";
import {
  CheckCircle2,
  Cpu,
  FlaskConical,
  GitCompare,
  Play,
  Shield,
  ShieldAlert,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api.js";
import { EvaluationTrendChart, RadarMetricsChart } from "./Charts.js";

export function EvalLabView({
  skills,
  initialSkillId,
  sandboxStatus,
  modelAdapters,
  onEvaluated,
}: {
  skills: SkillCatalogRecord[];
  initialSkillId: string | null;
  sandboxStatus: SandboxStatus | null;
  modelAdapters: ModelAdapterInfo[];
  onEvaluated: () => Promise<void>;
}) {
  const [skillId, setSkillId] = useState(() => initialSkillId ?? skills[0]?.skill.id ?? "");
  const [benchmarkId, setBenchmarkId] = useState("core-skill-quality");
  const [seed, setSeed] = useState(42);
  const [adapterMode, setAdapterMode] = useState<"deterministic" | "llm">("deterministic");
  const [suites, setSuites] = useState<BenchmarkSuite[]>([]);
  const [trends, setTrends] = useState<EvaluationTrendPoint[]>([]);
  const [evaluations, setEvaluations] = useState<EvaluationReport[]>([]);
  const [baselineId, setBaselineId] = useState("");
  const [currentId, setCurrentId] = useState("");
  const [regression, setRegression] = useState<EvaluationRegressionReport | null>(null);
  const [policyProfile, setPolicyProfile] = useState<PolicyProfileId>("standard-team");
  const [policySigned, setPolicySigned] = useState(false);
  const [policyResult, setPolicyResult] = useState<PolicyEvaluationResult | null>(null);
  const [report, setReport] = useState<EvaluationReport | null>(
    () =>
      skills.find((s) => s.skill.id === (initialSkillId ?? skills[0]?.skill.id))
        ?.latestEvaluation ?? null,
  );
  const [workerPid, setWorkerPid] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSkillId) {
      setSkillId(initialSkillId);
      const found = skills.find((s) => s.skill.id === initialSkillId);
      if (found?.latestEvaluation) setReport(found.latestEvaluation);
    }
  }, [initialSkillId, skills]);

  useEffect(() => {
    api
      .listBenchmarks()
      .then((res) => {
        setSuites(res.suites);
        if (res.suites[0] && !benchmarkId) setBenchmarkId(res.suites[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!skillId) {
      setTrends([]);
      setEvaluations([]);
      setRegression(null);
      setPolicyResult(null);
      return;
    }
    setPolicyResult(null);
    setBaselineId("");
    setCurrentId("");
    api
      .getEvaluationTrends(skillId)
      .then((res) => setTrends(res.trends))
      .catch(() => {});
    api
      .getRegressions(skillId)
      .then((res) => {
        setEvaluations(res.evaluations);
        setRegression(res.comparison);
        if (res.comparison) {
          setBaselineId(res.comparison.baselineId);
          setCurrentId(res.comparison.currentId);
        }
      })
      .catch(() => {
        setEvaluations([]);
        setRegression(null);
      });
  }, [skillId]);

  async function compareRuns(nextBaselineId: string, nextCurrentId: string) {
    if (!skillId || !nextBaselineId || !nextCurrentId) return;
    setBaselineId(nextBaselineId);
    setCurrentId(nextCurrentId);
    setError(null);
    try {
      const res = await api.getRegressions(skillId, {
        baselineId: nextBaselineId,
        currentId: nextCurrentId,
      });
      setEvaluations(res.evaluations);
      setRegression(res.comparison);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to compare evaluation runs");
    }
  }

  const llmAdapter = modelAdapters.find((m) => m.mode === "llm-configured" && m.configured);
  const llmConfigured = Boolean(llmAdapter);
  const lastDelta =
    trends.length >= 2
      ? Number(
          (
            trends[trends.length - 1]!.compositeScore - trends[trends.length - 2]!.compositeScore
          ).toFixed(1),
        )
      : null;

  async function runPolicyGate() {
    if (!skillId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.checkPolicy(skillId, {
        profileId: policyProfile,
        archiveSigned: policySigned,
      });
      setPolicyResult(res.policyResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Policy check failed");
    } finally {
      setBusy(false);
    }
  }

  async function runEval() {
    if (!skillId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.evaluateSkill(skillId, { benchmarkId, seed, adapterMode });
      setReport(res.report);
      setWorkerPid(res.workerPid);
      const [tRes, rRes] = await Promise.all([
        api.getEvaluationTrends(skillId),
        api.getRegressions(skillId),
      ]);
      setTrends(tRes.trends);
      setEvaluations(rRes.evaluations);
      setRegression(rRes.comparison);
      if (rRes.comparison) {
        setBaselineId(rRes.comparison.baselineId);
        setCurrentId(rRes.comparison.currentId);
      }
      await onEvaluated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setBusy(false);
    }
  }

  const avgCompat =
    report && report.compatibilityMatrix.length > 0
      ? report.compatibilityMatrix.reduce((acc, r) => acc + r.score, 0) /
        report.compatibilityMatrix.length
      : 0;

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <div className="sf-panel rounded-xl p-4 flex flex-wrap items-end justify-between gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 flex-1 min-w-[260px]">
          <div>
            <label className="block text-[11px] sf-muted mb-1">Target Skill</label>
            <select
              value={skillId}
              onChange={(e) => {
                setSkillId(e.target.value);
                const found = skills.find((s) => s.skill.id === e.target.value);
                setReport(found?.latestEvaluation ?? null);
              }}
              aria-label="Target skill for evaluation"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs font-mono"
            >
              {skills.map((s) => (
                <option key={s.skill.id} value={s.skill.id}>
                  {s.skill.id}@{s.skill.version}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] sf-muted mb-1">Benchmark Suite</label>
            <select
              value={benchmarkId}
              onChange={(e) => setBenchmarkId(e.target.value)}
              aria-label="Benchmark suite"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs font-mono"
            >
              {suites.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id}@{b.version}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] sf-muted mb-1">Deterministic Seed</label>
            <input
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 42)}
              aria-label="Evaluation seed"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] sf-muted mb-1">Evaluation Adapter</label>
            <select
              value={adapterMode}
              onChange={(e) => setAdapterMode(e.target.value as "deterministic" | "llm")}
              aria-label="Evaluation adapter mode"
              className="w-full sf-inset rounded-lg px-2.5 py-2 text-xs font-mono"
            >
              <option value="deterministic">deterministic-builtin</option>
              <option value="llm" disabled={!llmConfigured}>
                {llmConfigured ? "llm-configured (active)" : "llm (env key unset)"}
              </option>
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={runEval}
          disabled={busy || !skillId}
          className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 flex items-center gap-1.5"
        >
          <Play className="w-3.5 h-3.5" />
          {busy ? "Running in Worker…" : "Run Benchmark Evaluation"}
        </button>
      </div>

      {/* Sandbox & Adapter Transparency */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="sf-panel rounded-xl p-3.5 text-xs flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">
              Sandbox Posture:{" "}
              <span className="font-mono text-amber-400">
                {sandboxStatus?.mode ?? "static-only"}
              </span>
              {workerPid ? ` (worker PID ${workerPid})` : ""}
            </div>
            <p className="sf-muted mt-0.5">{sandboxStatus?.reason}</p>
          </div>
        </div>
        <div className="sf-panel rounded-xl p-3.5 text-xs flex items-start gap-2.5">
          <Cpu className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Evaluation Adapter</div>
            <p className="sf-muted mt-0.5">
              {adapterMode === "llm" ? (
                llmAdapter ? (
                  <>
                    Selected: <span className="font-mono text-emerald-300">{llmAdapter.name}</span>{" "}
                    (env credentials active)
                  </>
                ) : (
                  <>
                    Selected: <span className="font-mono text-amber-300">Live LLM Adapter</span>{" "}
                    (configure SKILLFORGE_LLM_PROVIDER + SKILLFORGE_LLM_API_KEY)
                  </>
                )
              ) : (
                <>
                  Selected:{" "}
                  <span className="font-mono text-cyan-300">Deterministic Built-In Evaluator</span>{" "}
                  (zero external API keys required)
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {report && (
        <>
          {/* Top Metrics + Radar + Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 sf-panel rounded-xl p-4 flex flex-col items-center justify-center">
              <div className="text-xs font-semibold mb-2 flex items-center gap-1.5">
                <FlaskConical className="w-3.5 h-3.5 text-amber-400" />
                Multi-Dimensional Profile
              </div>
              <RadarMetricsChart
                data={[
                  { label: "Correct", value: report.metrics.correctness },
                  { label: "Safety", value: report.metrics.safety },
                  { label: "Reliable", value: report.metrics.reliability },
                  { label: "PassRate", value: report.metrics.passRate },
                  { label: "Portable", value: avgCompat },
                ]}
              />
              <div className="mt-2 text-center">
                <span className="text-2xl font-mono font-bold text-emerald-400">
                  {report.metrics.compositeScore}
                </span>
                <span className="text-xs sf-muted ml-1.5">
                  / 100 Composite ({report.metrics.latencyMs}ms)
                </span>
                {report.usage && (
                  <div className="text-[11px] font-mono sf-muted mt-1">
                    {report.usage.totalTokens} tokens • ${report.usage.estimatedCostUsd.toFixed(6)}{" "}
                    ({report.usage.costMethod})
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-8 sf-panel rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  Transparent Score Breakdown ({report.benchmarkId}@{report.benchmarkVersion})
                </h3>
                <span className="font-mono text-[11px] sf-muted">
                  {report.evalConfigVersion} • seed={report.seed}
                </span>
              </div>
              <div className="space-y-2.5">
                {report.scoreBreakdown.map((row) => (
                  <div key={row.dimension} className="sf-inset rounded-lg p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">
                        {row.dimension}{" "}
                        <span className="font-mono sf-muted">
                          (weight {Math.round(row.weight * 100)}%)
                        </span>
                      </span>
                      <span className="font-mono text-amber-400">
                        {row.rawScore}/100 (+{row.weightedContribution})
                      </span>
                    </div>
                    <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-amber-400"
                        style={{ width: `${Math.min(100, row.rawScore)}%` }}
                      />
                    </div>
                    <p className="text-[11px] sf-muted">{row.explanation}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Confidence & Limitations */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 sf-panel rounded-xl p-4 space-y-1.5 border-l-4 border-l-amber-500">
              <div className="text-xs font-semibold">
                Confidence & Limitations ({report.confidence.level})
              </div>
              <ul className="list-disc pl-5 text-xs sf-muted space-y-1">
                {report.confidence.limitations.map((lim, i) => (
                  <li key={i}>{lim}</li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-6 sf-panel rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
                  Evaluation History Trend ({trends.length} run{trends.length === 1 ? "" : "s"})
                  {lastDelta !== null && (
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                        lastDelta >= 0
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {lastDelta >= 0 ? `+${lastDelta}` : lastDelta} vs prev
                    </span>
                  )}
                </span>
                <span className="font-mono text-[10px] sf-muted">
                  Amber: Composite • Cyan: Safety
                </span>
              </div>
              <EvaluationTrendChart points={trends} />
            </div>
          </div>

          {/* Governance Policy Gate + Run Regression Diff */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 sf-panel rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-cyan-400" />
                  Governance Policy Gate
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-normal sf-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={policySigned}
                      onChange={(e) => setPolicySigned(e.target.checked)}
                      className="accent-cyan-500"
                    />
                    Signed release
                  </label>
                  <select
                    value={policyProfile}
                    onChange={(e) => setPolicyProfile(e.target.value as PolicyProfileId)}
                    aria-label="Policy compliance profile"
                    className="sf-inset rounded-lg px-2 py-1 text-xs font-mono"
                  >
                    <option value="strict-enterprise">strict-enterprise</option>
                    <option value="standard-team">standard-team</option>
                    <option value="permissive-oss">permissive-oss</option>
                  </select>
                  <button
                    type="button"
                    onClick={runPolicyGate}
                    disabled={busy || !skillId}
                    className="px-3 py-1 rounded-lg text-xs font-medium bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 hover:bg-cyan-500/30"
                  >
                    Run Policy Gate
                  </button>
                </div>
              </div>
              {policyResult ? (
                <div className="space-y-2 text-xs">
                  <div
                    className={`rounded-lg px-3 py-2 border font-mono flex items-center justify-between ${
                      policyResult.passed
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                        : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                    }`}
                  >
                    <span>
                      POLICY {policyResult.passed ? "PASSED" : "FAILED"} ({policyResult.profileId})
                    </span>
                    <span>score={policyResult.score}/100</span>
                  </div>
                  {policyResult.findings.map((f, idx) => (
                    <div key={idx} className="sf-inset rounded-lg p-2.5 space-y-0.5">
                      <div className="font-mono text-[11px] flex items-center justify-between">
                        <span
                          className={f.severity === "error" ? "text-rose-400" : "text-amber-400"}
                        >
                          [{f.severity.toUpperCase()}] {f.ruleId}
                        </span>
                      </div>
                      <div>{f.message}</div>
                      <div className="text-[11px] sf-muted">Fix: {f.remediation}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs sf-muted">
                  Validate risk caps, licenses, security coverage, DAG acyclicity, and score
                  thresholds against an enterprise release policy.
                </p>
              )}
            </div>

            <div className="lg:col-span-6 sf-panel rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <GitCompare className="w-3.5 h-3.5 text-amber-400" />
                  Regression Diff (Latest vs Previous)
                </span>
                {regression && (
                  <span
                    className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                      regression.regressionDetected
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    }`}
                  >
                    {regression.regressionDetected ? "REGRESSION" : "CLEAN"}
                  </span>
                )}
              </div>
              {evaluations.length >= 2 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <select
                    value={baselineId}
                    aria-label="Baseline evaluation run"
                    onChange={(e) => void compareRuns(e.target.value, currentId)}
                    className="sf-inset rounded px-2 py-1 font-mono"
                  >
                    {evaluations.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        Base: {ev.skillVersion} ({ev.metrics.compositeScore.toFixed(1)}) •{" "}
                        {ev.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={currentId}
                    aria-label="Current evaluation run"
                    onChange={(e) => void compareRuns(baselineId, e.target.value)}
                    className="sf-inset rounded px-2 py-1 font-mono"
                  >
                    {evaluations.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        Head: {ev.skillVersion} ({ev.metrics.compositeScore.toFixed(1)}) •{" "}
                        {ev.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {regression ? (
                <div className="space-y-2 text-xs">
                  <div className="grid grid-cols-4 gap-2 font-mono text-[11px]">
                    <div className="sf-inset rounded p-2">
                      <div className="sf-muted text-[10px]">Composite</div>
                      <div>
                        {regression.compositeDelta >= 0
                          ? `+${regression.compositeDelta}`
                          : regression.compositeDelta}
                      </div>
                    </div>
                    <div className="sf-inset rounded p-2">
                      <div className="sf-muted text-[10px]">Safety</div>
                      <div>
                        {regression.safetyDelta >= 0
                          ? `+${regression.safetyDelta}`
                          : regression.safetyDelta}
                      </div>
                    </div>
                    <div className="sf-inset rounded p-2">
                      <div className="sf-muted text-[10px]">Correct</div>
                      <div>
                        {regression.correctnessDelta >= 0
                          ? `+${regression.correctnessDelta}`
                          : regression.correctnessDelta}
                      </div>
                    </div>
                    <div className="sf-inset rounded p-2">
                      <div className="sf-muted text-[10px]">PassRate</div>
                      <div>
                        {regression.passRateDelta >= 0
                          ? `+${regression.passRateDelta}`
                          : regression.passRateDelta}
                        %
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] sf-muted">{regression.summary}</p>
                  {(regression.caseRegressions.length > 0 || regression.caseFixes.length > 0) && (
                    <div className="space-y-1 pt-0.5 text-[11px] font-mono">
                      {regression.caseRegressions.map((c) => (
                        <div
                          key={`reg-${c.caseId}`}
                          className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-rose-300"
                        >
                          [-REGRESSION] {c.name}: {c.details}
                        </div>
                      ))}
                      {regression.caseFixes.map((c) => (
                        <div
                          key={`fix-${c.caseId}`}
                          className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300"
                        >
                          [+FIXED] {c.name}: {c.details}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs sf-muted">
                  Run a second benchmark evaluation on this skill to inspect cross-run score and
                  case regression diffs.
                </p>
              )}
            </div>
          </div>

          {/* Runtime Compatibility + Case Results */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 sf-panel rounded-xl p-4 space-y-2.5">
              <h3 className="text-sm font-semibold">Model/Runtime Compatibility Matrix</h3>
              <div className="space-y-1.5">
                {report.compatibilityMatrix.map((rt) => (
                  <div
                    key={rt.runtime}
                    className="sf-inset rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="font-mono font-medium">{rt.runtime}</div>
                      <div className="text-[11px] sf-muted">{rt.notes}</div>
                    </div>
                    <span
                      className={`font-mono font-semibold ${
                        rt.compatible ? "text-emerald-400" : "text-amber-400"
                      }`}
                    >
                      {rt.score}%
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 sf-panel rounded-xl p-4 space-y-2.5">
              <h3 className="text-sm font-semibold">
                Case & Benchmark Results ({report.caseResults.length})
              </h3>
              <div className="space-y-1.5">
                {report.caseResults.map((c) => (
                  <div
                    key={c.caseId}
                    className="sf-inset rounded-lg px-3 py-2 text-xs flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-2">
                      {c.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      )}
                      <div>
                        <div className="font-medium">
                          {c.name}{" "}
                          <span className="font-mono text-[10px] sf-muted">[{c.category}]</span>
                        </div>
                        <div className="text-[11px] sf-muted">{c.details}</div>
                      </div>
                    </div>
                    <span className="font-mono text-[11px] sf-muted shrink-0">{c.latencyMs}ms</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
