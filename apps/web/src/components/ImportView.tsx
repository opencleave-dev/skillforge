import { useEffect, useState } from "react";
import type { RepoAnalysisReport, SkillPackage } from "@skillforge/core";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCode2,
  FolderGit2,
  FolderOpen,
  GitFork,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { api, type VerifyPackageResult } from "../lib/api.js";
import { CategoryPill, RiskBadge } from "./Charts.js";

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]!);
      }
      resolve(btoa(binary));
    };
    reader.onerror = () => reject(reader.error ?? new Error("File read failed"));
    reader.readAsArrayBuffer(file);
  });
}

export function ImportView({
  onSkillSaved,
  onOpenInStudio,
}: {
  onSkillSaved: () => Promise<void>;
  onOpenInStudio: (skill: SkillPackage) => void;
}) {
  const [githubUrl, setGithubUrl] = useState("");
  const [localDir, setLocalDir] = useState("fixtures/sample-repo");
  const [expectedPublicKeyPem, setExpectedPublicKeyPem] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [report, setReport] = useState<RepoAnalysisReport | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyPackageResult | null>(null);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [history, setHistory] = useState<
    Array<{
      id: string;
      sourceType: string;
      sourceLabel: string;
      filesScanned: number;
      proposedCount: number;
      createdAt: string;
      report: RepoAnalysisReport;
    }>
  >([]);

  function refreshHistory() {
    api
      .listImports()
      .then((res) => setHistory(res.imports))
      .catch(() => {});
  }

  useEffect(() => {
    refreshHistory();
  }, []);

  async function runSampleImport() {
    setBusy(true);
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    try {
      const res = await api.importSampleRepo();
      setReport(res.report);
      setNotice(
        `Statically analyzed ${res.report.filesScanned} files from bundled sample-repo (zero scripts executed).`,
      );
      refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sample import failed");
    } finally {
      setBusy(false);
    }
  }

  async function runGitHubImport(e: React.FormEvent) {
    e.preventDefault();
    if (!githubUrl.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    try {
      const res = await api.importGitHubRepo(githubUrl.trim());
      setReport(res.report);
      setNotice(
        `Imported public repo '${res.report.sourceLabel}' (${res.report.filesScanned} files scanned statically).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitHub import failed");
    } finally {
      setBusy(false);
    }
  }

  async function runLocalImport(e: React.FormEvent) {
    e.preventDefault();
    if (!localDir.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    try {
      const res = await api.importLocalDir(localDir.trim());
      setReport(res.report);
      setNotice(
        `Analyzed local folder '${res.report.sourceLabel}' (${res.report.filesScanned} files, zero execution).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Local import failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    try {
      if (file.name.endsWith(".zip")) {
        const contentBase64 = await fileToBase64(file);
        const res = await api.importArchive({
          filename: file.name,
          contentBase64,
          expectedPublicKeyPem: expectedPublicKeyPem.trim() || undefined,
        });
        if (res.kind === "skill-package") {
          setVerifyResult(res.verifyResult);
          setReport(null);
          setNotice(
            `Verified packaged archive '${file.name}': integrity=${res.verifyResult.integrityVerified}.`,
          );
        } else {
          setReport(res.report);
          setNotice(
            `Analyzed ZIP archive '${file.name}' statically (${res.report.filesScanned} files).`,
          );
        }
      } else {
        const text = await file.text();
        const res = await api.importArchive({
          filename: file.name,
          files: [{ path: file.name, content: text }],
        });
        if (res.kind === "repo-analysis") {
          setReport(res.report);
          setNotice(`Parsed '${file.name}' statically.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  }

  async function saveProposedSkill(skill: SkillPackage) {
    setBusy(true);
    setError(null);
    try {
      await api.createSkill(
        skill,
        `Imported via static analyzer (${skill.source?.origin ?? "import"})`,
      );
      setSavedIds((prev) => ({ ...prev, [skill.id]: true }));
      await onSkillSaved();
      setNotice(`Saved '${skill.id}@${skill.version}' to SQLite catalog.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save skill");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Safety Guarantee Banner */}
      <div className="sf-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-emerald-500">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-semibold">
              Zero-Execution Static Import & Analysis Pipeline
            </h2>
            <p className="text-xs sf-muted mt-0.5">
              Parses SKILL.md, AGENTS.md, CLAUDE.md, .cursorrules/.mdc, CI workflows, and
              skillforge.json safely without ever running imported scripts.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={runSampleImport}
          className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 flex items-center gap-1.5"
        >
          <Layers className="w-4 h-4" />
          Analyze Bundled Sample Repo
        </button>
      </div>

      {/* Three Import Connectors */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <form onSubmit={runGitHubImport} className="sf-panel rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <GitFork className="w-4 h-4 text-amber-400" />
            Public GitHub Repository
          </div>
          <p className="text-xs sf-muted">
            Inspects public github.com repositories via GitHub REST API (SSRF-blocked, read-only).
          </p>
          <input
            type="text"
            value={githubUrl}
            onChange={(e) => setGithubUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            aria-label="Public GitHub repository URL"
            className="w-full sf-inset rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:border-amber-500"
          />
          <button
            type="submit"
            disabled={busy || !githubUrl.trim()}
            className="w-full px-3 py-2 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50 disabled:opacity-50"
          >
            Fetch & Analyze Public Repo
          </button>
        </form>

        <form onSubmit={runLocalImport} className="sf-panel rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FolderOpen className="w-4 h-4 text-cyan-400" />
            Local Workspace Directory
          </div>
          <p className="text-xs sf-muted">
            Analyze a local project relative to workspace root (symlinks & escapes blocked).
          </p>
          <input
            type="text"
            value={localDir}
            onChange={(e) => setLocalDir(e.target.value)}
            placeholder="fixtures/sample-repo"
            aria-label="Local workspace directory path"
            className="w-full sf-inset rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:border-amber-500"
          />
          <button
            type="submit"
            disabled={busy || !localDir.trim()}
            className="w-full px-3 py-2 rounded-lg text-xs font-medium sf-panel-2 hover:border-cyan-500/50 disabled:opacity-50"
          >
            Scan Local Folder
          </button>
        </form>

        <div className="sf-panel rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Upload className="w-4 h-4 text-emerald-400" />
            Upload Archive / Skill File
          </div>
          <p className="text-xs sf-muted">
            Upload a `.skillpack.zip` (verifies SHA-256), project `.zip`, `SKILL.md`, `AGENTS.md`,
            or `.mdc`.
          </p>
          <label className="flex flex-col items-center justify-center sf-inset rounded-lg border border-dashed sf-border py-5 px-3 cursor-pointer hover:border-amber-500/60 transition text-center">
            <Upload className="w-5 h-5 sf-muted mb-1.5" />
            <span className="text-xs font-medium">Choose .zip, .md, .mdc, or .json</span>
            <input
              type="file"
              accept=".zip,.md,.mdc,.json,.cursorrules"
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
          <textarea
            rows={2}
            value={expectedPublicKeyPem}
            onChange={(e) => setExpectedPublicKeyPem(e.target.value)}
            placeholder="Optional trusted Ed25519 SPKI PEM (-----BEGIN PUBLIC KEY-----)"
            aria-label="Expected Ed25519 public key PEM"
            className="w-full sf-inset rounded-lg p-2 text-[11px] font-mono focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Package Verification Output (when uploading .skillpack.zip) */}
      {verifyResult && (
        <div className="sf-panel rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold">
                Verified Package: {verifyResult.skill.name}{" "}
                <span className="font-mono text-xs text-amber-400">
                  {verifyResult.skill.id}@{verifyResult.skill.version}
                </span>
              </h3>
              <p className="text-xs sf-muted">
                SHA-256 Integrity: {verifyResult.integrityVerified ? "PASSED" : "FAILED"} • Ed25519
                Signature:{" "}
                {verifyResult.signaturePresent
                  ? verifyResult.signatureVerified
                    ? `VERIFIED (${verifyResult.signerFingerprint?.slice(0, 12)}…)`
                    : "INVALID"
                  : "Unsigned"}{" "}
                • {verifyResult.filesFound.length} packaged files
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onOpenInStudio(verifyResult.skill)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50"
              >
                Open in Studio
              </button>
              <button
                type="button"
                onClick={() => saveProposedSkill(verifyResult.skill)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400"
              >
                Install into Catalog
              </button>
            </div>
          </div>

          {(verifyResult.checksumErrors.length > 0 || verifyResult.signatureErrors.length > 0) && (
            <div className="rounded-lg bg-rose-500/10 border border-rose-500/40 p-3 text-xs text-rose-300 space-y-1">
              {[...verifyResult.checksumErrors, ...verifyResult.signatureErrors].map((msg, idx) => (
                <div key={idx}>{msg}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Repository Analysis Report */}
      {report && (
        <div className="space-y-4">
          <div className="sf-panel rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold flex items-center gap-2">
                  <FolderGit2 className="w-4 h-4 text-amber-400" />
                  Static Analysis: {report.sourceLabel}
                </h3>
                <p className="text-xs sf-muted font-mono mt-0.5">
                  files={report.filesScanned} • bytes={report.totalBytes} • executionPerformed=
                  {String(report.executionPerformed)} • formats=[
                  {report.formatsFound.join(", ") || "none"}]
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {report.detectedStack.map((st) => (
                  <span
                    key={st}
                    className="px-2 py-0.5 text-[11px] font-mono rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                  >
                    {st}
                  </span>
                ))}
              </div>
            </div>

            {report.risks.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold flex items-center gap-1.5 text-amber-400">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Static Findings & Unexecuted Scripts ({report.risks.length})
                </h4>
                <div className="space-y-1.5">
                  {report.risks.map((r, i) => (
                    <div
                      key={`${r.code}-${i}`}
                      className="sf-inset rounded-lg px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-mono text-amber-300">{r.code}</span>{" "}
                        <span className="sf-muted">({r.file}):</span> {r.message}
                      </div>
                      <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                        {r.severity}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Proposed Skills */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">
              Proposed Reusable Skills ({report.proposedSkills.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {report.proposedSkills.map((sk) => (
                <div
                  key={sk.id}
                  className="sf-panel rounded-xl p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">{sk.name}</div>
                        <div className="font-mono text-[11px] text-amber-400">
                          {sk.id}@{sk.version}
                        </div>
                      </div>
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded sf-inset sf-muted">
                        {sk.source?.formatDetected}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <CategoryPill category={sk.category} />
                      <RiskBadge risk={sk.permissions.riskClass} />
                    </div>
                    <p className="text-xs sf-muted">{sk.description}</p>
                    <div className="text-[11px] font-mono sf-muted">
                      Provenance: {sk.source?.provenanceFiles.join(", ")}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-2 border-t sf-border">
                    <button
                      type="button"
                      onClick={() => onOpenInStudio(sk)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel-2 hover:border-amber-500/50"
                    >
                      Review & Edit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => saveProposedSkill(sk)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      {savedIds[sk.id] ? "Saved ✓" : "Save to Catalog"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* File Provenance Table */}
          <div className="sf-panel rounded-xl p-4 space-y-2">
            <h4 className="text-xs font-semibold flex items-center gap-1.5">
              <FileCode2 className="w-3.5 h-3.5 text-cyan-400" />
              Inspected File Provenance ({report.fileProvenance.length})
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead>
                  <tr className="border-b sf-border sf-muted">
                    <th className="py-1.5 pr-3">File Path</th>
                    <th className="py-1.5 pr-3">Role</th>
                    <th className="py-1.5 pr-3">Size</th>
                    <th className="py-1.5">Detected Capabilities</th>
                  </tr>
                </thead>
                <tbody>
                  {report.fileProvenance.map((fp) => (
                    <tr key={fp.path} className="border-b sf-border/50">
                      <td className="py-1.5 pr-3 text-amber-300">{fp.path}</td>
                      <td className="py-1.5 pr-3">{fp.role}</td>
                      <td className="py-1.5 pr-3 sf-muted">{fp.sizeBytes}B</td>
                      <td className="py-1.5 sf-muted">
                        {fp.detectedCapabilities.join(", ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="sf-panel rounded-xl p-4 space-y-2">
          <h4 className="text-xs font-semibold flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-amber-400" />
            Recent Static Import Audit History ({history.length})
          </h4>
          <div className="space-y-1.5">
            {history.slice(0, 6).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setReport(item.report);
                  setVerifyResult(null);
                }}
                className="w-full text-left sf-inset rounded-lg px-3 py-2 text-xs font-mono flex flex-wrap items-center justify-between gap-2 hover:border-amber-500/50 transition"
              >
                <span>
                  <span className="text-amber-300">{item.sourceLabel}</span>{" "}
                  <span className="sf-muted">[{item.sourceType}]</span>
                </span>
                <span className="sf-muted">
                  {item.filesScanned} files • {item.proposedCount} proposed
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
