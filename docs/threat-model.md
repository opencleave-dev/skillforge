# SkillForge Sandbox Threat Model

SkillForge treats every imported repository, `SKILL.md`, `AGENTS.md`, `.cursorrules`, and `.skillpack.zip` archive as **untrusted input**.

## Trust Boundaries

1. **Static Analysis & Import Boundary**
   - Local directory imports enforce `fs.realpathSync` containment inside the configured import root and skip all symlinks (`lstat.isSymbolicLink()`).
   - File count (`250`), per-file size (`256 KB`), and total snapshot size (`2 MB`) are strictly bounded.
   - Public GitHub imports strictly validate HTTPS `github.com` URLs, disallow private IPs/localhost/custom hosts (anti-SSRF), and only download text metadata/files from `api.github.com` and `raw.githubusercontent.com`.
   - **Zero code execution:** Scripts (`.sh`, `.ps1`, `.py`, `.js`) are inspected strictly as UTF-8 text for capability provenance and risk surfacing; they are never spawned during import or validation.

2. **Archive & Zip-Slip Boundary**
   - Both normalized `entryPath` and raw ZIP header `unsafeOriginalName` are checked with `isSafeRelativePath()` before reading or unpacking.
   - Parent traversal (`..`), Windows drive prefixes (`C:\`), UNC paths, backslashes, null bytes, and URI schemes are rejected.
   - `CHECKSUMS.sha256` verifies SHA-256 integrity across every file on re-import.

3. **Untrusted Instruction Linting**
   - Static regex rules flag prompt-injection overrides (`ignore previous instructions`), remote pipe execution (`curl ... | bash`, `Invoke-Expression`), credential store access (`~/.ssh`, `.aws/credentials`), and hidden bidirectional Unicode spoofing (`U+202A–U+202E`, zero-width chars).
   - Permission consistency checks reject skills claiming `network: "none"` while requiring `http.fetch` or referencing `curl`/`wget`.

4. **Evaluation Worker & Container Boundary**
   - Evaluations execute in a separate OS child process (`@skillforge/worker`) with explicit timeout termination (`SIGKILL`).
   - Container execution (`runInContainerSandbox`) probes for `docker` or `podman` using `execFile` (no shell). When present, containers run with `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user=65534:65534`, `--pids-limit=64`, `--memory=128m`, `--cpus=0.5`, and read-only workspace mounts.
   - **Automatic Static-Only Fallback:** Whenever Docker/Podman is absent (or `SKILLFORGE_SANDBOX_MODE=static-only` is set), execution is disabled and every API response, CLI output, evaluation report, and UI badge explicitly reports **`static-only mode`**. Untrusted code is never executed on the host.
