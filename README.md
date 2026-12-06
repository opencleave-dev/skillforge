<div align="center">

# SkillForge

**Build, test, and ship agent skills like software.**

[![CI](https://github.com/opencleave-dev/skillforge/actions/workflows/ci.yml/badge.svg)](https://github.com/opencleave-dev/skillforge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Node.js >=22.13](https://img.shields.io/badge/Node.js-%3E%3D22.13-emerald.svg)](package.json)
[![Package Schema v1.0.0](https://img.shields.io/badge/Package_Schema-v1.0.0-cyan.svg)](packages/core/schemas/skillforge-package.schema.json)
[![Security Policy](https://img.shields.io/badge/Sandbox-Static--Only_Safe_Fallback-blue.svg)](docs/threat-model.md)

</div>

SkillForge is an open-source, model-independent operating system for discovering, importing, authoring, validating, benchmarking, versioning, and safely distributing reusable AI-agent skills. Instead of treating skills as fragile markdown snippets, SkillForge packages them as schema-validated, least-privilege, versioned software assets with reproducible evaluations and dependency graphs.

[Architecture](docs/architecture.md) · [Package Format](docs/package-format.md) · [Threat Model](docs/threat-model.md) · [ADRs](docs/decisions/0001-monorepo-and-sqlite.md) · [Contributing](CONTRIBUTING.md)

![SkillForge Marketplace & Inspector](docs/screenshots/marketplace.png)

## Features

- **Verified Skills Marketplace & Workspace Isolation**: Search, filter by category (`workflow`, `languages`, `devops`, `testing`, `docs`, `security`, `git`, `meta-skills`), risk tier, and runtime target, isolate skill namespaces across named **Workspaces**, inspect live **Workspace SBOMs (`skillforge-sbom/v1`)**, compare two skills side-by-side, inspect permission envelopes, and sort by evaluation dimensions (never by GitHub stars alone). Ships with 10 clearly labeled `Demo Fixture` skills in `default`.
- **Zero-Execution Static Import & Analysis**: Import public GitHub repositories (`github.com`), local project folders, `.zip` / `.skillpack.zip` archives (with ZIP-bomb bounds and trusted SPKI public-key pinning), or the bundled `fixtures/sample-repo` project. Parses `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`/`.mdc`, and `skillforge.json` statically—**never executing imported scripts**.
- **Authoring Studio & Version Diffing**: Edit metadata, SemVer bumps (`+patch`, `+minor`, `+major`), runtime compatibility targets, markdown instructions, JSON Schema input/output contracts, test payloads live in the **Contract Playground**, required tools, dependencies, granular permissions, and deterministic test cases with immutable version snapshots and line-by-line diffs.
- **Validation & Governance Policy Engine**: Enforces the published [SkillForge Package JSON Schema (v1.0.0)](packages/core/schemas/skillforge-package.schema.json), strict SemVer ranges, path-traversal / Zip-Slip prevention, untrusted instruction linting (prompt injection, remote pipe execution, secret harvesting, Unicode bidi spoofing), and organizational release gates (`strict-enterprise`, `standard-team`, `permissive-oss`).
- **Evaluation Laboratory (Worker-Isolated)**: Runs benchmarks (`core-skill-quality@1.2.0`, `security-adversarial@1.1.0`, `eval-config/3.0.0`) inside an isolated child-process worker (`@skillforge/worker`) with transparent score breakdowns, radar profiles, **Evaluation History Trend** charts, **Run Regression Diffs**, token/USD usage telemetry (`zero-local` vs API-reported live `OpenAICompatibleAdapter` & `GeminiAdapter`), runtime compatibility matrices, and explicit `Confidence & Limitations` disclosures.
- **Dependency & Risk Graph**: Interactive SVG graph of skill-to-skill and skill-to-tool dependencies detecting cycles, missing packages, SemVer incompatibilities, and transitive privilege escalations, with one-click **`skillforge.lock.json`** resolution.
- **Signed Packaging, in-toto Bundles & Multi-Target CLI**: Pack checksummed `.skillpack.zip` bundles (`CHECKSUMS.sha256`), sign and verify with **WebCrypto Ed25519 attestations (`SIGNATURE.ed25519.json`)**, emit transitive dependency lockfiles (`skillforge.lock.json`) and signed `.skillbundle.json` releases with **`in-toto/v1`** provenance statements, generate Workspace SBOMs, and export to `skillforge`, `skill-md`, `agents-md`, `cursor` (`.mdc`), and `mcp` formats via UI or CLI (`validate`, `inspect`, `test`, `policy`, `eval-diff`, `keygen`, `pack`, `verify`, `lock`, `bundle`, `sbom`, `export`, `import`, `diff`, `graph`, `doctor`).

![SkillForge Evaluation Lab](docs/screenshots/eval-lab.png)

![SkillForge Dependency Graph](docs/screenshots/dependency-graph.png)

## Architecture

SkillForge uses a typed TypeScript `pnpm` monorepo separating domain logic, storage, isolated evaluation workers, HTTP API, CLI, and web UI:

| Package / App        | Responsibility                                                                                                                                                                                                                                | Key Entry                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `@skillforge/core`   | Browser-safe domain engine, JSON Schema, validators, static analyzers, graph engine, deterministic + async LLM evaluator, cost/regression diff, policy gates, Ed25519 signing, lockfiles, `in-toto` release bundles, SBOMs, and Node adapters | [`packages/core/src/index.ts`](packages/core/src/index.ts)       |
| `@skillforge/db`     | Relational store supporting embedded `node:sqlite` (`DatabaseSync`) by default and PostgreSQL (`pg`) via `DATABASE_URL` with workspace namespaces, version snapshots, trends, benchmarks, and imports                                         | [`packages/db/src/store.ts`](packages/db/src/store.ts)           |
| `@skillforge/worker` | Separate OS child-process evaluation boundary (`child_process.fork`) with `SIGKILL` timeout enforcement and container runtime detection                                                                                                       | [`packages/worker/src/client.ts`](packages/worker/src/client.ts) |
| `@skillforge/server` | Hono typed REST API with Zod payload validation, workspace isolation, policy gates, regression diffs, SBOM & `in-toto` bundle verification, and static web host                                                                               | [`apps/server/src/app.ts`](apps/server/src/app.ts)               |
| `@skillforge/cli`    | Standalone `skillforge` CLI (`validate`, `inspect`, `test`, `policy`, `eval-diff`, `keygen`, `pack`, `verify`, `lock`, `bundle`, `sbom`, `export`, `import`, `diff`, `graph`, `doctor`)                                                       | [`apps/cli/src/cli.ts`](apps/cli/src/cli.ts)                     |
| `@skillforge/web`    | React 19 + Vite 8 + Tailwind CSS v4 workstation UI with Workspace Switcher, SBOM viewer, Policy Gate, Regression Diff, Contract Playground, Trend Charts, and Ed25519 Signing                                                                 | [`apps/web/src/App.tsx`](apps/web/src/App.tsx)                   |

See [docs/architecture.md](docs/architecture.md), [docs/V3_PLAN.md](docs/V3_PLAN.md), and [docs/decisions/](docs/decisions/0001-monorepo-and-sqlite.md) for architectural details.

## Package Format (`skillforge/v1`)

The canonical manifest schema is published at [`packages/core/schemas/skillforge-package.schema.json`](packages/core/schemas/skillforge-package.schema.json) and served live at `GET /api/schema`. See [docs/package-format.md](docs/package-format.md) for the full specification covering contracts, permissions, test cases, `.skillpack.zip` layout, and `CHECKSUMS.sha256` verification.

## Sandbox Threat Model

SkillForge treats all imported repositories, instruction files, and skill archives as **untrusted**:

- **Static-Only Analysis**: Importing and linting never execute imported `.sh`, `.ps1`, `.py`, or `.js` files.
- **Zip-Slip & Traversal Defense**: Both `entryPath` and raw `unsafeOriginalName` ZIP headers, filesystem permission scopes, and provenance paths reject `..`, drive prefixes, backslashes, UNC paths, and symlink escapes.
- **Container Isolation & Automatic Static-Only Mode**: When Docker or Podman is detected, execution uses `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user=65534:65534`, `--pids-limit=64`, and `--memory=128m`. When neither container runtime is present, SkillForge **automatically enforces `static-only` mode**—disabling untrusted code execution completely and reporting that posture explicitly across UI, API, and CLI.

See [docs/threat-model.md](docs/threat-model.md) for the complete security boundary model.

## Prerequisites

- **Node.js** `>=22.13.0` (verified on `v26.14.0` with built-in `node:sqlite`)
- **pnpm** `12.25.1` (or `>=10`)
- **Optional**: Docker or Podman for isolated container sandbox verification (automatically switches to `static-only` mode when absent)

## Quick Start

```bash
# 1. Install pinned dependencies
pnpm install

# 2. Build all packages and the React UI
pnpm build

# 3. Start SkillForge server + UI (http://127.0.0.1:4310)
pnpm start
```

For hot-reloading development of both API (`4310`) and Vite UI (`5173`):

```bash
pnpm dev:all
```

## CLI Usage

```bash
pnpm cli --help
pnpm cli doctor
pnpm cli validate fixtures/sample-repo/SKILL.md --strict
pnpm cli inspect pr-review-gatekeeper
pnpm cli test pr-review-gatekeeper --benchmark core-skill-quality --seed 42 --out ./tmp/eval.json
pnpm cli policy pr-review-gatekeeper --profile strict-enterprise --eval ./tmp/eval.json --signed
pnpm cli eval-diff ./tmp/eval-base.json ./tmp/eval.json --fail-on-regression
pnpm cli keygen --out-dir ./tmp/keys --prefix release
pnpm cli pack pr-review-gatekeeper --sign ./tmp/keys/release.key.pem --out ./tmp/pr-review.skillpack.zip
pnpm cli verify ./tmp/pr-review.skillpack.zip --pubkey ./tmp/keys/release.pub.pem
pnpm cli lock pr-review-gatekeeper --out ./tmp/skillforge.lock.json
pnpm cli bundle pr-review-gatekeeper --sign ./tmp/keys/release.key.pem --out ./tmp/release.skillbundle.json
pnpm cli bundle ./tmp/release.skillbundle.json --verify --pubkey ./tmp/keys/release.pub.pem
pnpm cli sbom --workspace default --out ./tmp/workspace.sbom.json
pnpm cli export pr-review-gatekeeper --target cursor --out ./tmp/exports
pnpm cli diff pr-review-gatekeeper fixtures/sample-repo/SKILL.md
pnpm cli import fixtures/sample-repo
pnpm cli graph fixtures/adversarial/dependency-cycle.json
```

## Verification & Testing

```bash
pnpm format:check   # Prettier check
pnpm lint           # ESLint flat config across all packages
pnpm typecheck      # Strict TypeScript check across all workspaces
pnpm build          # Compile TS packages + production Vite bundle
pnpm test           # Vitest unit, adversarial, SQLite, worker IPC, API & CLI tests
pnpm test:e2e       # Playwright browser E2E journey & screenshot verification
```

## Configuration

Copy `.env.example` to `.env` only when overriding defaults locally (never commit `.env`):

| Variable                  | Default                | Purpose                                                                             |
| ------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `PORT`                    | `4310`                 | HTTP server port                                                                    |
| `HOST`                    | `127.0.0.1`            | Bind address                                                                        |
| `SKILLFORGE_DB_PATH`      | `./data/skillforge.db` | SQLite database file path (when `DATABASE_URL` is unset)                            |
| `DATABASE_URL`            | unset                  | Optional PostgreSQL connection string (`postgresql://...`) for `PostgresSkillStore` |
| `SKILLFORGE_SEED_DEMO`    | `true`                 | Seed 10 demo skills and 2 benchmarks when DB is empty                               |
| `SKILLFORGE_SANDBOX_MODE` | `auto`                 | `auto`, `static-only`, or `container`                                               |
| `GITHUB_TOKEN`            | unset                  | Optional token increasing GitHub REST rate limits for public repos                  |
| `SKILLFORGE_LLM_PROVIDER` | `deterministic`        | Optional live adapter (`deterministic` \| `openai-compatible` \| `gemini`)          |
| `SKILLFORGE_LLM_MODEL`    | unset                  | Model identifier used by configured LLM adapter                                     |
| `SKILLFORGE_LLM_API_KEY`  | unset                  | Required only when an external LLM adapter is enabled                               |
| `SKILLFORGE_LLM_BASE_URL` | unset                  | Optional custom base URL for OpenAI-compatible or Gemini gateways                   |

## Known Limitations

- **Deterministic Evaluation Default**: Without an explicit external LLM key (`SKILLFORGE_LLM_PROVIDER` + `SKILLFORGE_LLM_API_KEY`), evaluations run deterministically without fabricating AI calls; live adapter runs require explicit user environment configuration and are verified offline in CI with mocked HTTP transports.
- **Host Container Availability**: On hosts without Docker or Podman (including standard Windows workstations without Docker Desktop running), SkillForge enforces `static-only` mode and refuses to run untrusted scripts on the host.
- **PostgreSQL Verification Scope**: `PostgresSkillStore` uses parameterized `pg` queries tested end-to-end against an in-process transactional `PgPoolLike` harness in CI when a managed PostgreSQL instance is not provisioned.

## Roadmap

1. Sigstore / OIDC keyless transparency log (Rekor) publication hooks layered on top of SkillForge's `in-toto` v1 provenance envelopes.
2. Multi-tenant RBAC, SSO authentication, and bidirectional registry federation on top of `PostgresSkillStore`.
3. Per-model live pricing tables and automated nightly regression schedules via CI matrix runners.

## Contributing

Contributions are welcome! Please review [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md). Licensed under the [MIT License](LICENSE).
