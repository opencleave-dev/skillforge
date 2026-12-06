# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-06

### Added

- **Governance Policy Engine (`@skillforge/core`, API, CLI, Web UI)**: Declarative release gates (`strict-enterprise`, `standard-team`, `permissive-oss`) enforcing risk tier ceilings, unrestricted network/subprocess bans, SPDX license allowlists, minimum evaluation scores, security test coverage, DAG acyclicity, and optional Ed25519 signature checks (`evaluateSkillPolicy`, `GET /api/policies`, `POST /api/skills/:id/policy-check`, CLI `policy`, and UI Policy Gate panel).
- **Token/USD Usage Accounting & Regression Diffing (`@skillforge/core`, `@skillforge/db`, API, CLI, Web UI)**: Upgraded `EvaluationReport` (`eval-config/3.0.0`) with honest usage accounting (`zero-local` for offline deterministic runs; `api-reported` / `deterministic-char-estimate` on live LLM adapters) and added `compareEvaluationRuns` (`POST /api/evaluations/compare`, `GET /api/skills/:id/regressions`, CLI `eval-diff` + `test --baseline --fail-on-regression`, and Eval Lab Regression Diff view).
- **Transitive Release Bundles & in-toto Provenance (`@skillforge/core`, API, CLI, Web UI)**: Added `buildWorkspaceBundle` and `verifyWorkspaceBundle` generating deterministic `.skillbundle.json` release bundles with `https://in-toto.io/Statement/v1` provenance statements signed via Ed25519 (`POST /api/skills/:id/bundle`, `POST /api/bundles/verify`, CLI `bundle`, and UI ExportModal builder/verifier).
- **Workspace Namespace Isolation & SBOMs (`@skillforge/db`, API, CLI, Web UI)**: Added `workspaces` tables and idempotent `workspace_id` migrations in both SQLite and PostgreSQL (`listWorkspaces`, `createWorkspace`, `X-SkillForge-Workspace` / `?workspace=` scoping), `generateWorkspaceSbom` (`GET /api/workspaces/sbom`, CLI `sbom`), top-bar Workspace Switcher + Creator, and Marketplace SBOM Inspector.

### Fixed & Hardened

- **in-toto Provenance Envelope Verification (`@skillforge/core`)**: Extended `buildStatementDigestPayload` to bind `bundleId`, `workspaceId`, `maxEffectiveRisk`, and `lockfileHealthy` into the signed digest payload, and added `validateProvenanceStatement` in `verifyWorkspaceBundle()` to strictly validate `_type`, `predicateType`, subject digests, and predicate fields (rejecting tampered envelopes even when manifest hashes are untouched).
- **Batched SQLite Catalog Queries (`@skillforge/db`)**: Replaced the `2N + 1` per-skill evaluation/version queries inside `SqliteSkillStore.listSkills()` with batched lookup maps and deterministic `created_at DESC, rowid DESC` latest-evaluation tie-breaking.
- **Eval Lab & Marketplace UX Polish (`@skillforge/web`)**: Added per-case regression/fix badges (`caseRegressions` / `caseFixes`), a `"Signed release"` toggle on Governance Policy Gate (`archiveSigned`), and cross-run baseline/head selectors inside `EvalLabView`; added `Escape`-key dismissal to the Workspace SBOM modal and empty-workspace quick actions (`Import Repo / Archive`, `Open Authoring Studio`, `Reset Filters`) inside `MarketplaceView`.

## [0.2.0] - 2026-12-05

### Added

- **Ed25519 Cryptographic Package Signing (`@skillforge/core`, API, CLI, Web UI)**: Browser-safe WebCrypto Ed25519 keypair generation (`generateSigningKeyPair`), detached `.skillpack.zip` attestation (`SIGNATURE.ed25519.json` over `CHECKSUMS.sha256` with SPKI SHA-256 fingerprints), strict signature/tamper/key-mismatch rejection on unpack (`verifyAndUnpackSkillArchive`), ephemeral dev key signing UI inside `ExportModal`, signature status display in `ImportView`, `POST /api/keys/ephemeral`, and CLI commands `keygen` and `verify`.
- **Live Async Model Adapters & Evaluation Trends (`@skillforge/core`, `@skillforge/worker`, `@skillforge/db`, Web UI)**: `OpenAICompatibleAdapter` and `GeminiAdapter` behind strict env-var gating (`SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`, `SKILLFORGE_LLM_MODEL`) with request timeouts and output character caps inside `evaluateSkillPackageAsync` (`eval-config/2.0.0`), plus `GET /api/evaluations/trends` and SVG `EvaluationTrendChart` in `EvalLabView`.
- **PostgreSQL Persistence Path (`@skillforge/db`)**: `PostgresSkillStore` (`pg@8.23.1`) implementing `AsyncSkillStore` with parameterized SQL queries, `POSTGRES_MIGRATIONS`, transactional `upsertSkill`, and `createAsyncSkillStoreFromEnv()` auto-selecting PostgreSQL via `DATABASE_URL` with zero-config `SqliteSkillStore` fallback.
- **Transitive Lockfiles & Contract Playground (`@skillforge/core`, API, CLI, Web UI)**: Deterministic `skillforge.lock.json` dependency closure resolver (`resolveSkillLockfile`) detecting cycles/version conflicts and computing effective privilege ceilings (`GET /api/skills/:id/lock`, CLI `lock`, UI resolver in `ExportModal` and `DependencyGraphView`), plus interactive **Live Input Contract Playground** in `StudioView` (`POST /api/skills/:id/contract-test`, `testSkillInputContract`, `generateSampleContractInput`).

### Fixed & Hardened

- **Signature & Decompression Hardening (`@skillforge/core`, `@skillforge/server`)**: Enforced `signedFile === "CHECKSUMS.sha256"` and non-empty signature checks in `verifyChecksumsSignature`, added `MAX_ARCHIVE_ENTRIES` (`200`) and `MAX_ARCHIVE_UNCOMPRESSED_BYTES` (`16 MiB`) ZIP-bomb guards in `verifyAndUnpackSkillArchive` and `/api/import/archive`, handled corrupt ZIP uploads with HTTP `400`, and supported optional `expectedPublicKeyPem` pinning on archive imports.
- **PostgreSQL Pool Session Pinning & N+1 Removal (`@skillforge/db`)**: Added `connect()` session pinning (`PgClientLike`) so `upsertSkill()` transactions execute atomically on a single PostgreSQL client, and batched `PostgresSkillStore.listSkills()` evaluation/version metadata into 3 concurrent queries.
- **Charts, Provenance UI & CLI Diagnostics (`@skillforge/web`, `@skillforge/cli`)**: Increased `RadarMetricsChart` padding to prevent label overlap, made overlapping `EvaluationTrendChart` Safety/Composite lines visually distinct with hover tooltips and score deltas, added **Copy Public Key** in `ExportModal`, added optional trusted Ed25519 SPKI verification + full error display in `ImportView`, made `EvalLabView` adapter notes dynamic, and expanded `skillforge doctor` to report store driver and adapter readiness.

## [0.1.0] - 2026-12-05

### Added

- **Core Domain Engine (`@skillforge/core`)**: Published `skillforge-package.schema.json` (v1.0.0), Ajv + SemVer validation, path-traversal & Zip-Slip protection, untrusted instruction security linter, static parsers (`SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`/`.mdc`, `skillforge.json`), static repo analyzer, dependency graph analyzer (cycle/missing/conflict/privilege escalation), deterministic built-in evaluator + `ModelAdapter` interface, checksummed `.skillpack.zip` packager, multi-target exporters (`skillforge`, `skill-md`, `agents-md`, `cursor`, `mcp`), and sandbox isolation policy builder.
- **Durable Relational Store (`@skillforge/db`)**: Built on Node's built-in `node:sqlite` (`DatabaseSync`) with migrations, version snapshots, evaluation run history, import audit trail, and 10 seeded demo skills across 8 categories + 2 versioned benchmark suites.
- **Isolated Worker Boundary (`@skillforge/worker`)**: Separate child-process evaluation runner with timeout enforcement and automatic `static-only` fallback when Docker/Podman is absent.
- **Typed API Server (`@skillforge/server`)**: Hono REST API with Zod payload validation, SSRF-protected public GitHub importer, local/archive importers, diff endpoint, round-trip package verifier, and production static UI serving.
- **CLI (`@skillforge/cli`)**: Working `skillforge` CLI with `validate`, `inspect`, `test`, `pack`, `export`, `import`, `graph`, `diff`, and `doctor` commands.
- **Workbench UI (`@skillforge/web`)**: React 19 + Vite 8 + Tailwind CSS v4 Foundry Graphite console featuring Marketplace + Comparison, Static Importer, Authoring Studio + Diff Viewer, Evaluation Lab + Radar Chart, Interactive Dependency Graph, and Schema/CLI explorer.
- **Tests & CI**: Unit, adversarial security, SQLite persistence, worker IPC, API round-trip, CLI subprocess, and Playwright browser E2E verification + GitHub Actions CI workflow.
