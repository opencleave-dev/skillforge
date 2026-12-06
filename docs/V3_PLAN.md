# SkillForge V3 Plan & Acceptance Checklist

> **Version Target:** `0.3.0`  
> **Theme:** Governance policy gates, token/USD cost & regression telemetry, DSSE/in-toto provenance bundles, and workspace isolation + SBOMs.

## 1. V3 Engineering Scope

1. **Governance Policy Engine & Release Gate (`@skillforge/core`, API, CLI, Web UI)**
   - Built-in policy profiles (`strict-enterprise`, `standard-team`, `permissive-oss`) enforcing `maxRiskClass`, unrestricted network/subprocess bans, license allowlists, minimum composite evaluation scores, security test coverage, dependency cycle checks, and optional signed archive requirements (`evaluateSkillPolicy`).
   - API endpoints `GET /api/policies` and `POST /api/skills/:id/policy-check`, CLI command `skillforge policy <target>`, and live Governance Policy Gate panel in the Workbench UI.

2. **Token & USD Cost Accounting + Evaluation Regression Diffing (`@skillforge/core`, `@skillforge/db`, `@skillforge/worker`, API, CLI, Web UI)**
   - Extend `EvaluationReport` (`evalConfigVersion = "eval-config/3.0.0"`) with `usage` (`promptTokens`, `completionTokens`, `totalTokens`, `estimatedCostUsd`, `costMethod`: `"api-reported"` | `"deterministic-char-estimate"` | `"zero-local"`). Capture real `usage` tokens from `OpenAICompatibleAdapter` and `GeminiAdapter` responses while reporting explicit zero local cost for deterministic offline runs.
   - Implement `compareEvaluationRuns(baseline, current)` computing composite, safety, correctness, reliability, pass rate, and latency deltas plus per-case regressions/fixes (`POST /api/evaluations/compare`, `GET /api/skills/:id/regressions`, CLI `skillforge eval-diff`, and interactive Regression Diff view inside `EvalLabView`).

3. **Workspace Multi-Skill Release Bundles & in-toto Provenance Attestations (`@skillforge/core`, API, CLI, Web UI)**
   - Implement `buildWorkspaceBundle` / `verifyWorkspaceBundle` packaging a root skill, full transitive `skillforge.lock.json`, SHA-256 digests, and an `in-toto` Statement (`predicateType: "https://skillforge.dev/attestations/skill-release/v1"`) signed with Ed25519 when a private key is supplied.
   - Expose `POST /api/skills/:id/bundle`, `POST /api/bundles/verify`, CLI `skillforge bundle <target>`, and bundle/attestation preview inside `ExportModal`.

4. **Workspace Namespace Isolation & Skill SBOM (`@skillforge/db`, API, CLI, Web UI)**
   - Add multi-workspace scoping (`workspace_id` defaulting to `"default"`, indexed across SQLite and PostgreSQL migrations cleanly with zero-downtime column migrations on existing DBs).
   - Expose workspace creation/listing/selection (`GET /api/workspaces`, `POST /api/workspaces`, `X-SkillForge-Workspace` header / `?workspace=` query) and live **Workspace SBOM (`generateWorkspaceSbom`)** export (`GET /api/workspaces/sbom` + CLI `skillforge sbom`).

## 2. Acceptance Checklist

- [x] Governance policy profiles (`strict-enterprise`, `standard-team`, `permissive-oss`) tested across core, API, CLI (`policy`), and UI.
- [x] Token & USD cost accounting and `compareEvaluationRuns` regression diffing tested across core (`OpenAICompatibleAdapter`, `GeminiAdapter`, deterministic zero-cost), DB, API, CLI (`eval-diff`), and UI.
- [x] Transitive `.skillbundle.json` packaging + Ed25519 `in-toto` provenance verification tested across core, API, CLI (`bundle`), and UI.
- [x] Workspace isolation (`workspace_id` migration compatibility in SQLite + PostgreSQL) and `generateWorkspaceSbom` tested across DB, API, CLI (`sbom`), and UI.
- [x] Full Playwright E2E flow covering V3 UI surfaces (Workspace Switcher, Policy Gate, Regression Diff, Bundle/Attestation, SBOM) passes cleanly with updated screenshots.
- [x] Full local verification gate (`format:check`, `lint`, `build`, `typecheck`, `test`, `test:e2e`) passing at `v0.3.0` (GitHub Actions `CI` + `CodeQL` verified post-push).
