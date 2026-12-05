import { useEffect, useState } from "react";
import type { SandboxStatus } from "@skillforge/core";
import { Copy, Lock, Shield, Terminal } from "lucide-react";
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
    title: "Run isolated worker benchmark evaluation",
    cmd: "pnpm cli test pr-review-gatekeeper --benchmark core-skill-quality --seed 42",
  },
  {
    title: "Pack checksummed .skillpack.zip release bundle",
    cmd: "pnpm cli pack pr-review-gatekeeper --out ./dist/pr-review.skillpack.zip",
  },
  {
    title: "Export skill to Cursor, AGENTS.md, SKILL.md, or MCP",
    cmd: "pnpm cli export pr-review-gatekeeper --target cursor --out ./exports",
  },
  {
    title: "Check host container sandbox posture",
    cmd: "pnpm cli doctor",
  },
];

export function SchemaCliView({ sandboxStatus }: { sandboxStatus: SandboxStatus | null }) {
  const [schema, setSchema] = useState<Record<string, unknown> | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  useEffect(() => {
    api
      .getSchema()
      .then((s) => setSchema(s))
      .catch(() => {});
  }, []);

  async function copyCmd(cmd: string, idx: number) {
    await navigator.clipboard.writeText(cmd);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1500);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-5 space-y-4">
        <div className="sf-panel rounded-xl p-4 space-y-3">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Terminal className="w-4 h-4 text-amber-400" />
            SkillForge CLI Reference
          </h2>
          <p className="text-xs sf-muted">
            Run every validation, static import, benchmark, graph audit, pack, and export step from
            terminal or CI pipelines.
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
        <pre className="sf-inset rounded-lg p-3 text-[11px] font-mono overflow-auto max-h-[640px] leading-relaxed">
          {schema ? JSON.stringify(schema, null, 2) : "Loading JSON Schema…"}
        </pre>
      </div>
    </div>
  );
}
