import { useEffect, useState } from "react";
import type { ExportTarget, SkillPackage } from "@skillforge/core";
import { CheckCircle2, Copy, Download, PackageCheck, ShieldCheck, X } from "lucide-react";
import { api, type VerifyPackageResult } from "../lib/api.js";

const TARGETS: Array<{ id: ExportTarget; label: string; desc: string }> = [
  { id: "skillforge", label: "SkillForge JSON", desc: "Canonical .skillpack.json manifest" },
  { id: "skill-md", label: "SKILL.md", desc: "Portable Markdown + YAML frontmatter" },
  { id: "agents-md", label: "AGENTS.md", desc: "Repository agent guidelines snippet" },
  { id: "cursor", label: "Cursor (.mdc)", desc: "Scoped .cursor/rules rule file" },
  { id: "mcp", label: "MCP Bundle", desc: "Model Context Protocol prompt descriptor" },
];

export function ExportModal({ skill, onClose }: { skill: SkillPackage; onClose: () => void }) {
  const [target, setTarget] = useState<ExportTarget>("skillforge");
  const [exportPreview, setExportPreview] = useState<{
    filename: string;
    content: string;
  } | null>(null);
  const [packed, setPacked] = useState<{
    packageFilename: string;
    checksums: Record<string, string>;
    files: string[];
    archiveBase64: string;
  } | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyPackageResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    setError(null);
    api
      .exportSkill(skill.id, target)
      .then((res) => {
        if (active) setExportPreview({ filename: res.filename, content: res.content });
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Export failed");
      });
    return () => {
      active = false;
    };
  }, [skill.id, target]);

  async function handlePack() {
    setBusy(true);
    setError(null);
    setVerifyResult(null);
    try {
      const res = await api.packSkill(skill.id);
      setPacked(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to pack skill archive");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyRoundTrip() {
    if (!packed) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.verifyPackage({ archiveBase64: packed.archiveBase64 });
      setVerifyResult(res.verifyResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Round-trip verification failed");
    } finally {
      setBusy(false);
    }
  }

  function downloadZip() {
    if (!packed) return;
    const raw = atob(packed.archiveBase64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = packed.packageFilename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadTextExport() {
    if (!exportPreview) return;
    const blob = new Blob([exportPreview.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportPreview.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copyContent() {
    if (!exportPreview) return;
    await navigator.clipboard.writeText(exportPreview.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Pack and export ${skill.name}`}
    >
      <div className="sf-panel w-full max-w-4xl rounded-xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b sf-border">
          <div>
            <h2 className="text-base font-semibold">
              Pack & Export — {skill.name}{" "}
              <span className="font-mono text-xs text-amber-400">v{skill.version}</span>
            </h2>
            <p className="text-xs sf-muted mt-0.5">
              Build a checksummed .skillpack.zip release or export to model-independent runtime
              formats.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="p-1.5 rounded-lg hover:bg-slate-500/15"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Signed/Checksummed Archive Builder */}
          <div className="sf-panel-2 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <PackageCheck className="w-4 h-4 text-amber-400" />
                  Portable Checksummed Archive (.skillpack.zip)
                </h3>
                <p className="text-xs sf-muted mt-0.5">
                  Includes canonical manifest, SKILL.md, JSON Schemas, tests, and SHA-256 checksums.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePack}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {packed ? "Rebuild Package" : "Build .skillpack.zip"}
                </button>
                {packed && (
                  <>
                    <button
                      type="button"
                      onClick={downloadZip}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-amber-500/50 flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download ZIP
                    </button>
                    <button
                      type="button"
                      onClick={handleVerifyRoundTrip}
                      disabled={busy}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 flex items-center gap-1.5"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Re-Import & Verify
                    </button>
                  </>
                )}
              </div>
            </div>

            {packed && (
              <div className="sf-inset rounded-lg p-3 text-xs font-mono space-y-1.5">
                <div className="text-amber-400 font-semibold">
                  {packed.packageFilename} ({packed.files.length} files)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                  {Object.entries(packed.checksums).map(([file, sha]) => (
                    <div key={file} className="truncate sf-muted">
                      <span className="text-emerald-400">{sha.slice(0, 12)}…</span>{" "}
                      <span>{file}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {verifyResult && (
              <div
                className={`rounded-lg p-3 border text-xs ${
                  verifyResult.integrityVerified
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Round-Trip Verification:{" "}
                  {verifyResult.integrityVerified
                    ? `PASSED — ${verifyResult.skill.id}@${verifyResult.skill.version} SHA-256 & Schema Verified`
                    : "FAILED"}
                </div>
                <div className="mt-1 font-mono text-[11px] opacity-85">
                  Files verified: {verifyResult.filesFound.join(", ")}
                </div>
              </div>
            )}
          </div>

          {/* Multi-runtime Target Exporters */}
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {TARGETS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTarget(t.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                    target === t.id
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/50"
                      : "sf-panel-2 sf-muted hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {exportPreview && (
              <div className="sf-inset rounded-lg overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2 border-b sf-border text-xs">
                  <span className="font-mono text-amber-400">{exportPreview.filename}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={copyContent}
                      className="px-2 py-1 rounded sf-panel hover:border-amber-500/50 flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      {copied ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={downloadTextExport}
                      className="px-2 py-1 rounded sf-panel hover:border-amber-500/50 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Download
                    </button>
                  </div>
                </div>
                <pre className="p-3 text-xs font-mono overflow-auto max-h-64 leading-relaxed">
                  {exportPreview.content}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
