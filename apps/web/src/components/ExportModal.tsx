import { useEffect, useState } from "react";
import type {
  BundleVerifyResult,
  ExportTarget,
  PackageSignature,
  SigningKeyPair,
  SkillLockfile,
  SkillPackage,
  WorkspaceReleaseBundle,
} from "@skillforge/core";
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Lock,
  PackageCheck,
  ShieldCheck,
  X,
} from "lucide-react";
import { api, type VerifyPackageResult } from "../lib/api.js";

const TARGETS: Array<{ id: ExportTarget; label: string }> = [
  { id: "skillforge", label: "SkillForge JSON" },
  { id: "skill-md", label: "SKILL.md" },
  { id: "agents-md", label: "AGENTS.md" },
  { id: "cursor", label: "Cursor (.mdc)" },
  { id: "mcp", label: "MCP Bundle" },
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
    signature?: PackageSignature;
    files: string[];
    archiveBase64: string;
  } | null>(null);
  const [devKeyPair, setDevKeyPair] = useState<SigningKeyPair | null>(null);
  const [signEnabled, setSignEnabled] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyPackageResult | null>(null);
  const [lockfile, setLockfile] = useState<SkillLockfile | null>(null);
  const [bundle, setBundle] = useState<WorkspaceReleaseBundle | null>(null);
  const [bundleVerify, setBundleVerify] = useState<BundleVerifyResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedPubKey, setCopiedPubKey] = useState(false);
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

  async function handleGenerateKey() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.generateEphemeralKeyPair();
      setDevKeyPair(res.keyPair);
      setSignEnabled(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Key generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePack() {
    setBusy(true);
    setError(null);
    setVerifyResult(null);
    try {
      const signingKey =
        signEnabled && devKeyPair
          ? {
              privateKeyPem: devKeyPair.privateKeyPem,
              publicKeyPem: devKeyPair.publicKeyPem,
            }
          : undefined;
      const res = await api.packSkill(skill.id, signingKey);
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
      const res = await api.verifyPackage({
        archiveBase64: packed.archiveBase64,
        expectedPublicKeyPem: devKeyPair && packed.signature ? devKeyPair.publicKeyPem : undefined,
      });
      setVerifyResult(res.verifyResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Round-trip verification failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveLockfile() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.getSkillLockfile(skill.id);
      setLockfile(res.lockfile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lockfile resolution failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleBuildBundle() {
    setBusy(true);
    setError(null);
    setBundleVerify(null);
    try {
      const signingKey =
        signEnabled && devKeyPair
          ? {
              privateKeyPem: devKeyPair.privateKeyPem,
              publicKeyPem: devKeyPair.publicKeyPem,
            }
          : undefined;
      const res = await api.createWorkspaceBundle(skill.id, signingKey);
      setBundle(res.bundle);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to build workspace release bundle");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyBundle() {
    if (!bundle) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.verifyWorkspaceBundle(
        bundle,
        devKeyPair && bundle.signature ? devKeyPair.publicKeyPem : undefined,
      );
      setBundleVerify(res.verifyResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bundle verification failed");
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

  function downloadText(filename: string, content: string) {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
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
      <div className="sf-panel w-full max-w-4xl rounded-xl shadow-2xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b sf-border">
          <div>
            <h2 className="text-base font-semibold">
              Pack, Sign & Export — {skill.name}{" "}
              <span className="font-mono text-xs text-amber-400">v{skill.version}</span>
            </h2>
            <p className="text-xs sf-muted mt-0.5">
              Build a checksummed & Ed25519-signed .skillpack.zip release, resolve lockfiles, or
              export runtime formats.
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

          {/* Archive Builder + Ed25519 Signing */}
          <div className="sf-panel-2 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <PackageCheck className="w-4 h-4 text-amber-400" />
                  Portable Signed Archive (.skillpack.zip)
                </h3>
                <p className="text-xs sf-muted mt-0.5">
                  Embeds manifest, SKILL.md, JSON Schemas, tests, SHA-256 checksums, and optional
                  Ed25519 attestation.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleGenerateKey}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-cyan-500/50 flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5 text-cyan-400" />
                  {devKeyPair ? "Regenerate Dev Key" : "Generate Dev Ed25519 Key"}
                </button>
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

            {devKeyPair && (
              <div className="sf-inset rounded-lg p-3 text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono">
                  <span className="text-cyan-400">Ed25519 Dev Key:</span>{" "}
                  <span className="sf-muted">{devKeyPair.fingerprint.slice(0, 24)}…</span>
                  <span className="ml-2 text-[10px] sf-muted">
                    (ephemeral demo key — not persisted)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(devKeyPair.publicKeyPem);
                      setCopiedPubKey(true);
                      setTimeout(() => setCopiedPubKey(false), 1800);
                    }}
                    className="px-2 py-1 rounded sf-panel hover:border-cyan-500/50 text-[11px] flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedPubKey ? "Key Copied" : "Copy Public Key"}
                  </button>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={signEnabled}
                      onChange={(e) => setSignEnabled(e.target.checked)}
                    />
                    <span>Sign archive on pack</span>
                  </label>
                </div>
              </div>
            )}

            {packed && (
              <div className="sf-inset rounded-lg p-3 text-xs font-mono space-y-1.5">
                <div className="text-amber-400 font-semibold flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {packed.packageFilename} ({packed.files.length} files)
                  </span>
                  {packed.signature && (
                    <span className="text-cyan-300">
                      Signed ({packed.signature.algorithm}:{" "}
                      {packed.signature.fingerprint.slice(0, 14)}…)
                    </span>
                  )}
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
                    ? `PASSED — ${verifyResult.skill.id}@${verifyResult.skill.version} SHA-256${verifyResult.signatureVerified ? " + Ed25519 Signature" : ""} & Schema Verified`
                    : "FAILED"}
                </div>
                <div className="mt-1 font-mono text-[11px] opacity-85">
                  Files verified: {verifyResult.filesFound.join(", ")}
                  {verifyResult.signerFingerprint
                    ? ` • Signer: ${verifyResult.signerFingerprint.slice(0, 16)}…`
                    : ""}
                </div>
              </div>
            )}
          </div>

          {/* Lockfile Generator */}
          <div className="sf-panel-2 rounded-lg p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-cyan-400" />
                  Transitive Dependency Lockfile (skillforge.lock.json)
                </h3>
                <p className="text-[11px] sf-muted">
                  Resolves full dependency closure, manifest SHA-256 digests, and effective risk.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleResolveLockfile}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-cyan-500/50"
                >
                  Resolve Lockfile
                </button>
                {lockfile && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadText(
                        `${skill.id}.skillforge.lock.json`,
                        JSON.stringify(lockfile, null, 2),
                      )
                    }
                    className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-amber-500/50 flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    Download Lockfile
                  </button>
                )}
              </div>
            </div>
            {lockfile && (
              <pre className="sf-inset rounded-lg p-2.5 text-[11px] font-mono max-h-36 overflow-auto">
                {JSON.stringify(lockfile, null, 2)}
              </pre>
            )}
          </div>

          {/* V3 Transitive Workspace Bundle & in-toto Provenance */}
          <div className="sf-panel-2 rounded-lg p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Transitive Release Bundle &amp; in-toto Provenance (.skillbundle.json)
                </h3>
                <p className="text-[11px] sf-muted">
                  Packages root + closure manifests, SHA-256 digests, and an Ed25519-signed in-toto
                  v1 statement.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleBuildBundle}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-emerald-500/50"
                >
                  Build Release Bundle
                </button>
                {bundle && (
                  <>
                    <button
                      type="button"
                      onClick={handleVerifyBundle}
                      disabled={busy}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    >
                      Verify Bundle
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadText(
                          `${bundle.bundleId}.skillbundle.json`,
                          JSON.stringify(bundle, null, 2),
                        )
                      }
                      className="px-3 py-1.5 rounded-lg text-xs font-medium sf-panel hover:border-amber-500/50 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Download Bundle
                    </button>
                  </>
                )}
              </div>
            </div>
            {bundleVerify && (
              <div
                className={`rounded-lg p-2.5 text-xs font-mono border ${
                  bundleVerify.valid
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                }`}
              >
                Bundle Verification: {bundleVerify.valid ? "PASSED" : "FAILED"} • digest=
                {String(bundleVerify.digestMatches)} • lockfile=
                {String(bundleVerify.lockfileHealthy)}
                {bundleVerify.signatureVerified ? " • Ed25519 Signed" : ""}
              </div>
            )}
            {bundle && (
              <pre className="sf-inset rounded-lg p-2.5 text-[11px] font-mono max-h-36 overflow-auto">
                {JSON.stringify(bundle.provenance, null, 2)}
              </pre>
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
                      onClick={() => downloadText(exportPreview.filename, exportPreview.content)}
                      className="px-2 py-1 rounded sf-panel hover:border-amber-500/50 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Download
                    </button>
                  </div>
                </div>
                <pre className="p-3 text-xs font-mono overflow-auto max-h-56 leading-relaxed">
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
