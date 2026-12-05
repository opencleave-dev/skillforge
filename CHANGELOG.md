# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-05

### Added

- **Ed25519 Cryptographic Package Signing (`@skillforge/core`, API, CLI, Web UI)**: Browser-safe WebCrypto Ed25519 keypair generation (`generateSigningKeyPair`), detached `.skillpack.zip` attestation (`SIGNATURE.ed25519.json` over `CHECKSUMS.sha256` with SPKI SHA-256 fingerprints), strict signature/tamper/key-mismatch rejection on unpack (`verifyAndUnpackSkillArchive`), ephemeral dev key signing UI inside `ExportModal`, signature status display in `ImportView`, `POST /api/keys/ephemeral`, and CLI commands `keygen` and `verify`.
- **Live Async Model Adapters & Evaluation Trends (`@skillforge/core`, `@skillforge/worker`, `@skillforge/db`, Web UI)**: `OpenAICompatibleAdapter` and `GeminiAdapter` behind strict env-var gating (`SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`, `SKILLFORGE_LLM_MODEL`) with request timeouts and output character caps inside `evaluateSkillPackageAsync` (`eval-config/2.0.0`), plus `GET /api/evaluations/trends` and SVG `EvaluationTrendChart` in `EvalLabView`.
- **PostgreSQL Persistence Path (`@skillforge/db`)**: `PostgresSkillStore` (`pg@8.23.1`) implementing `AsyncSkillStore` with parameterized SQL queries, `POSTGRES_MIGRATIONS`, transactional `upsertSkill`, and `createAsyncSkillStoreFromEnv()` auto-selecting PostgreSQL via `DATABASE_URL` with zero-config `SqliteSkillStore` fallback.
- **Transitive Lockfiles & Contract Playground (`@skillforge/core`, API, CLI, Web UI)**: Deterministic `skillforge.lock.json` dependency closure resolver (`resolveSkillLockfile`) detecting cycles/version conflicts and computing effective privilege ceilings (`GET /api/skills/:id/lock`, CLI `lock`, UI resolver in `ExportModal` and `DependencyGraphView`), plus interactive **Live Input Contract Playground** in `StudioView` (`POST /api/skills/:id/contract-test`, `testSkillInputContract`, `generateSampleContractInput`).

## [0.1.0] - 2026-12-05

### Added

- **Core Domain Engine (`@skillforge/core`)**: Published `skillforge-package.schema.json` (v1.0.0), Ajv + SemVer validation, path-traversal & Zip-Slip protection, untrusted instruction security linter, static parsers (`SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`/`.mdc`, `skillforge.json`), static repo analyzer, dependency graph analyzer (cycle/missing/conflict/privilege escalation), deterministic built-in evaluator + `ModelAdapter` interface, checksummed `.skillpack.zip` packager, multi-target exporters (`skillforge`, `skill-md`, `agents-md`, `cursor`, `mcp`), and sandbox isolation policy builder.
- **Durable Relational Store (`@skillforge/db`)**: Built on Node's built-in `node:sqlite` (`DatabaseSync`) with migrations, version snapshots, evaluation run history, import audit trail, and 10 seeded demo skills across 8 categories + 2 versioned benchmark suites.
- **Isolated Worker Boundary (`@skillforge/worker`)**: Separate child-process evaluation runner with timeout enforcement and automatic `static-only` fallback when Docker/Podman is absent.
- **Typed API Server (`@skillforge/server`)**: Hono REST API with Zod payload validation, SSRF-protected public GitHub importer, local/archive importers, diff endpoint, round-trip package verifier, and production static UI serving.
- **CLI (`@skillforge/cli`)**: Working `skillforge` CLI with `validate`, `inspect`, `test`, `pack`, `export`, `import`, `graph`, `diff`, and `doctor` commands.
- **Workbench UI (`@skillforge/web`)**: React 19 + Vite 8 + Tailwind CSS v4 Foundry Graphite console featuring Marketplace + Comparison, Static Importer, Authoring Studio + Diff Viewer, Evaluation Lab + Radar Chart, Interactive Dependency Graph, and Schema/CLI explorer.
- **Tests & CI**: Unit, adversarial security, SQLite persistence, worker IPC, API round-trip, CLI subprocess, and Playwright browser E2E verification + GitHub Actions CI workflow.
