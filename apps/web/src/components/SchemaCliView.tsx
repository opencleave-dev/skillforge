import { useEffect, useState } from "react";
import type { SandboxStatus, ValidationResult } from "@skillforge/core";
import { Copy, Lock, Play, Shield, ShieldAlert, Terminal } from "lucide-react";
import { api } from "../lib/api.js";

const CLI_EXAMPLES = [
  {
    title: "Validate a SKILL.md or skillforge.json manifest",
    cmd: "pnpm cli validate fixtures/sample-repo/SKILL.md --strict",
  },
  {
    title: "Inspect contracts, tools, and permissions",
    cmd: "pnpm cli inspect pr-review-gatekeeper",
  },
  {
    title: "Run isolated worker benchmark evaluation (or --adapter llm)",
    cmd: "pnpm cli test pr-review-gatekeeper --benchmark core-skill-quality --seed 42",
  },
  {
    title: "Generate an Ed25519 signing keypair",
    cmd: "pnpm cli keygen --out-dir ./keys",
  },
  {
    title: "Pack checksummed and signed .skillpack.zip release bundle",
    cmd: "pnpm cli pack pr-review-gatekeeper --sign ./keys/skillforge-private.pem --out ./dist/pr-review.skillpack.zip",
  },
  {
    title: "Verify archive checksums and Ed25519 signature",
    cmd: "pnpm cli verify ./dist/pr-review.skillpack.zip --pubkey ./keys/skillforge-public.pem",
  },
  {
    title: "Generate transitive dependency lockfile (skillforge.lock.json)",
    cmd: "pnpm cli lock pr-review-gatekeeper --out ./skillforge.lock.json",
  },
  {
    title: "Export skill to Cursor, AGENTS.md, SKILL.md, or MCP",
    cmd: "pnpm cli export pr-review-gatekeeper --target cursor --out ./exports",
  },
  {
    title: "Diff two skill manifests or versions",
    cmd: "pnpm cli diff pr-review-gatekeeper fixtures/sample-repo/SKILL.md",
  },
  {
    title: "Check skill against strict-enterprise governance policy",
    cmd: "pnpm cli policy pr-review-gatekeeper --profile strict-enterprise --signed",
  },
  {
    title: "Compare baseline vs current evaluation runs for regressions",
    cmd: "pnpm cli eval-diff ./tmp/baseline.eval.json ./tmp/current.eval.json --fail-on-regression",
  },
  {
    title: "Build a signed transitive .skillbundle.json with in-toto provenance",
    cmd: "pnpm cli bundle pr-review-gatekeeper --sign ./keys/skillforge-signing.key.pem --out ./dist/release.skillbundle.json",
  },
  {
    title: "Emit Workspace Skill & Tool Inventory SBOM",
    cmd: "pnpm cli sbom --workspace default --out ./dist/skillforge.sbom.json",
  },
  {
    title: "Check host container sandbox, DB driver & adapter posture",
    cmd: "pnpm cli doctor",
  },
];

export function SchemaCliView({ sandboxStatus }: { sandboxStatus: SandboxStatus | null }) {
  const [schema, setSchema] = useState<Record<string, unknown> | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [probes, setProbes] = useState<
    Array<{
      id: string;
      label: string;
      format: "skillforge-json" | "skill-md";
      content: string;
    }>
  >([]);
  const [probeFormat, setProbeFormat] = useState<
    "skillforge-json" | "skill-md" | "agents-md" | "cursor-rules"
  >("skillforge-json");
  const [probeContent, setProbeContent] = useState("");
  const [probeResult, setProbeResult] = useState<ValidationResult | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);

  useEffect(() => {
    api
      .getSchema()
      .then((s) => setSchema(s))
      .catch(() => {});
    api
      .listAdversarialProbes()
      .then((res) => {
        setProbes(res.probes);
        if (res.probes[0]) {
          setProbeFormat(res.probes[0].format);
          setProbeContent(res.probes[0].content);
        }
      })
      .catch(() => {});
  }, []);

  async function copyCmd(cmd: string, idx: number) {
    await navigator.clipboard.writeText(cmd);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  }

  async function runValidationProbe(
    fmt: "skillforge-json" | "skill-md" | "agents-md" | "cursor-rules" = probeFormat,
    content: string = probeContent,
  ) {
    if (!content.trim()) return;
    setProbeBusy(true);
    try {
      const res = await api.validatePayload({
        format: fmt,
        content,
        strictTestsRequired: true,
      });
      setProbeResult(res.validation);
    } finally {
      setProbeBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Live Format & Adversarial Validation Sandbox */}
      <div className="sf-panel rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Interactive Validation & Adversarial Probe Sandbox
            </h2>
            <p className="text-xs sf-muted">
              Paste any skill manifest or load bundled adversarial fixtures to inspect exact schema,
              path-traversal, permission, and security lint explanations.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {probes.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setProbeFormat(p.format);
                  setProbeContent(p.content);
                  void runValidationProbe(p.format, p.content);
                }}
                className="px-2.5 py-1 rounded-lg text-[11px] font-mono sf-panel-2 hover:border-amber-500/50"
              >
                Probe: {p.id}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <select
                value={probeFormat}
                onChange={(e) =>
                  setProbeFormat(
                    e.target.value as "skillforge-json" | "skill-md" | "agents-md" | "cursor-rules",
                  )
                }
                aria-label="Validation input format"
                className="sf-inset rounded-lg px-2.5 py-1.5 text-xs font-mono"
              >
                <option value="skillforge-json">skillforge.json</option>
                <option value="skill-md">SKILL.md</option>
                <option value="agents-md">AGENTS.md</option>
                <option value="cursor-rules">.cursorrules / .mdc</option>
              </select>
              <button
                type="button"
                disabled={probeBusy || !probeContent.trim()}
                onClick={() => void runValidationProbe()}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                Run Validator
              </button>
            </div>
            <textarea
              rows={9}
              value={probeContent}
              onChange={(e) => setProbeContent(e.target.value)}
              aria-label="Payload to validate"
              className="w-full sf-inset rounded-lg p-3 text-xs font-mono leading-relaxed"
            />
          </div>

          <div className="lg:col-span-6 sf-inset rounded-lg p-3 space-y-2 max-h-72 overflow-y-auto">
            {!probeResult ? (
              <p className="text-xs sf-muted">
                Select a probe preset above or click &ldquo;Run Validator&rdquo; to inspect
                structured validation & security findings.
              </p>
            ) : (
              <>
                <div
                  className={`rounded-lg px-3 py-2 text-xs font-semibold border ${
                    probeResult.valid
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  }`}
                >
                  {probeResult.valid
                    ? "VALID — Passed schema and security checks"
                    : `REJECTED — ${probeResult.summary.errorCount} error(s), ${probeResult.summary.securityFindingCount} security finding(s)`}
                </div>
                {[...probeResult.errors, ...probeResult.warnings].map((issue, idx) => (
                  <div
                    key={`${issue.code}-${idx}`}
                    className="sf-panel-2 rounded-lg p-2.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between font-mono">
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
              </>
            )}
          </div>
        </div>
      </div>

      {/* CLI Reference & Published Schema */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 space-y-4">
          <div className="sf-panel rounded-xl p-4 space-y-3">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-amber-400" />
              SkillForge CLI Reference
            </h2>
            <p className="text-xs sf-muted">
              Run every validation, static import, benchmark, diff, graph audit, pack, and export
              step from terminal or CI pipelines.
            </p>
            <div className="space-y-2.5">
              {CLI_EXAMPLES.map((ex, i) => (
                <div key={ex.title} className="sf-inset rounded-lg p-3 space-y-1.5">
                  <div className="text-xs font-medium">{ex.title}</div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[11px] font-mono text-amber-300 break-all">{ex.cmd}</code>
                    <button
                      type="button"
                      onClick={() => copyCmd(ex.cmd, i)}
                      className="px-2 py-1 rounded text-[11px] sf-panel shrink-0 hover:border-amber-500/50 flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedIdx === i ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="sf-panel rounded-xl p-4 space-y-2.5">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-400" />
              Sandbox Threat Model & Isolation Policy
            </h3>
            <p className="text-xs sf-muted">{sandboxStatus?.reason}</p>
            {sandboxStatus && (
              <div className="sf-inset rounded-lg p-3 text-xs font-mono space-y-1">
                <div>mode: {sandboxStatus.mode}</div>
                <div>networkDisabled: {String(sandboxStatus.policy.networkDisabled)}</div>
                <div>readOnlyRootFs: {String(sandboxStatus.policy.readOnlyRootFs)}</div>
                <div>dropAllCapabilities: {String(sandboxStatus.policy.dropAllCapabilities)}</div>
                <div>
                  limits: mem={sandboxStatus.policy.memoryLimit}, cpu=
                  {sandboxStatus.policy.cpuLimit}, pids={sandboxStatus.policy.pidsLimit}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-7 sf-panel rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Shield className="w-4 h-4 text-cyan-400" />
              Published Package JSON Schema (v1.0.0)
            </h2>
            <a
              href="/api/schema"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-mono text-cyan-400 hover:underline"
            >
              GET /api/schema
            </a>
          </div>
          <pre className="sf-inset rounded-lg p-3 text-[11px] font-mono overflow-auto max-h-[680px] leading-relaxed">
            {schema ? JSON.stringify(schema, null, 2) : "Loading JSON Schema…"}
          </pre>
        </div>
      </div>
    </div>
  );
}
