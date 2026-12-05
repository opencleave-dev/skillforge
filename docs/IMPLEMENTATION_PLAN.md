# SkillForge Implementation Plan & Acceptance Checklist

> **Tagline:** _Build, test, and ship agent skills like software._

## 1. Architecture & Monorepo Structure

SkillForge uses a `pnpm` TypeScript monorepo separating domain logic, durable storage, isolated evaluation workers, typed HTTP API, CLI, and web UI:

- **`packages/core` (`@skillforge/core`)**: Model-independent domain engine, published JSON Schema (`schemas/skillforge-package.schema.json`), `SKILL.md` / `AGENTS.md` / `.cursorrules` / `CLAUDE.md` / `skillforge.json` parsers, static repository analyzer, validation & security linter, dependency graph analyzer, deterministic evaluation engine + `ModelAdapter` interface, packager/exporters, and container/static-only sandbox boundary.
- **`packages/db` (`@skillforge/db`)**: Durable relational persistence built on Node's built-in `node:sqlite` (`DatabaseSync`), schema migrations, immutable skill version snapshots, evaluation run history, benchmark suite versioning, and seeded demo catalog (10 skills across 8 categories + 2 versioned benchmark suites). Includes clean store interface for optional PostgreSQL expansion.
- **`packages/worker` (`@skillforge/worker`)**: Separate process boundary (`child_process` worker runner) for running skill evaluations with timeouts, memory caps, and container sandbox delegation (`docker`/`podman` when available, strict `static-only` mode otherwise).
- **`apps/server` (`@skillforge/server`)**: Hono typed REST API with Zod validation, SSRF-safe public GitHub repository fetcher, archive/local import endpoints, packaged roundtrip verification, and production static UI serving.
- **`apps/cli` (`@skillforge/cli`)**: `skillforge` CLI supporting `validate`, `inspect`, `test`, `pack`, `export`, `import`, `graph`, and `doctor` with `--json` output and exit codes.
- **`apps/web` (`@skillforge/web`)**: React 19 + TypeScript + Vite + Tailwind CSS v4 workstation UI ("Foundry Graphite" engineering console with light/dark theme toggle), featuring Marketplace, Import & Static Analyzer, Authoring Studio + Diff Viewer, Validation & Security Diagnostics, Evaluation Lab with SVG charts, Interactive Dependency Graph, and Package Export/Verify flow.
- **`fixtures/`**: Bundled sample project repository (`fixtures/sample-repo`) and adversarial fixtures (`fixtures/adversarial`) for malformed manifests, path traversal, dependency cycles, prompt injection, and network/permission mismatches.

## 2. Reversible Architectural Decisions

- **SQLite via `node:sqlite`**: Zero native compiler dependency on Windows/Linux/macOS with Node 26, durable relational integrity, easy local onboarding (`data/skillforge.db`), and clean store abstraction documented in `docs/decisions/0001-monorepo-and-sqlite.md`.
- **Deterministic Built-In Evaluator + Optional Env-Gated LLM Adapter**: Ensures full reproducibility and zero-key functionality while documenting real LLM integration boundaries (`docs/decisions/0002-deterministic-eval-and-model-adapters.md`).
- **Strict Sandbox Boundary with Automatic Static-Only Fallback**: Never executes untrusted code on the host when Docker/Podman is unavailable (`docs/decisions/0003-sandbox-boundary-and-static-only-fallback.md`).

## 3. Acceptance Checklist

- [x] Workspace initialized with pinned dependency versions, `pnpm-lock.yaml`, ESLint, Prettier, and strict TypeScript configs.
- [x] Published `skillforge-package.schema.json` and documented package format (`docs/package-format.md`).
- [x] 10 seeded demo skills spanning `workflow`, `languages`, `devops`, `testing`, `docs`, `security`, `git`, and `meta-skills`, clearly marked as demo fixtures, plus 2 versioned benchmark suites.
- [x] Static import & analysis for local folders, archive bundles, and public GitHub URLs without executing imported scripts; parsers for `SKILL.md`, `AGENTS.md`, `.cursorrules`/`.mdc`, `CLAUDE.md`, and `skillforge.json`.
- [x] Authoring studio with structured metadata, markdown instructions, examples, input/output contracts, dependencies, required tools, permissions, evaluation cases, version bumping, and diff view.
- [x] Validation engine catching schema errors, invalid semver, path traversal, dependency cycles, missing deps, permission mismatches, and untrusted instruction patterns with actionable explanations.
- [x] Evaluation laboratory executing in separate worker boundary with pass rate, correctness, reliability, safety, latency, compatibility matrix, transparent score breakdown, and confidence limitations.
- [x] Dependency graph visualizing skill-to-skill and skill-to-tool edges, cycle detection, missing deps, incompatible versions, and transitive permission risk.
- [x] Sandbox boundary enforcing `--network=none --read-only --cap-drop=ALL` when container runtime exists, and explicitly reporting `static-only mode` when absent.
- [x] Working CLI (`validate`, `inspect`, `test`, `pack`, `export`, plus `import`, `graph`, `doctor`) tested via real subprocess tests.
- [x] End-to-end acceptance flow verified: import bundled sample repo -> analyze -> edit/author skill -> validate -> run safe benchmark -> inspect score & graph -> export versioned package -> re-import & verify.
- [x] Adversarial test suite passing for malformed manifests, dependency cycles, path traversal, untrusted instructions, and attempted network access.
- [x] Playwright browser E2E suite passing and live application screenshots captured for `README.md`.
- [x] Complete OSS & governance docs (`README.md`, `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, `docs/architecture.md`, `docs/threat-model.md`, `AGENTS.md`, `.env.example`, `.github/workflows/ci.yml`).
- [x] Staged diff scanned for secrets, clean `main` branch commit history, and GitHub public repo ready to publish via `gh`.
