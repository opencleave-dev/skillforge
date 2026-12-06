# SkillForge Architecture

SkillForge treats AI-agent skills as portable, versioned, testable software packages rather than loose prompt snippets.

## System Topology

```text
+-------------------------------------------------------------------+
|                        apps/web (React + Vite)                    |
|  Marketplace | Import | Studio | Eval Lab | Graph | Schema & CLI  |
+----------------------------------+--------------------------------+
                                   | Typed HTTP JSON (/api/*)
+----------------------------------v--------------------------------+
|                     apps/server (Hono + Zod)                      |
|  Catalog API | Static Importers | GitHub SSRF Guard | Pack/Export |
+----------------+---------------------------------+----------------+
                 |                                 | IPC (child_process.fork)
+----------------v----------------+     +----------v----------------+
|    packages/db (node:sqlite)    |     | packages/worker           |
|  skills, skill_versions,        |     | EvaluationWorkerClient    |
|  skill_dependencies, eval_runs, |     | -> worker-process.ts      |
|  benchmark_suites, import_jobs  |     | -> Container / StaticOnly |
+----------------+----------------+     +----------+----------------+
                 |                                 |
+----------------v---------------------------------v----------------+
|                  packages/core (@skillforge/core)                 |
|  JSON Schema | Validator | Parsers | Graph | Eval | Pack | Policy |
+-------------------------------------------------------------------+
```

## Module Boundaries

- **`packages/core` (`@skillforge/core`)**: Pure TypeScript engine exported via browser-safe `.` (`src/index.ts`) and Node FS/process adapters `./node` (`src/node.ts`). Includes WebCrypto Ed25519 signing (`src/packager/signing.ts`), transitive lockfiles & contract testing (`src/packager/lockfile.ts`), release bundles & `in-toto` provenance + SBOMs (`src/packager/bundle.ts`), governance policy gates (`src/policy/policy-engine.ts`), and async evaluation + regression/cost telemetry (`src/eval/evaluator.ts`).
- **`packages/db` (`@skillforge/db`)**: Relational persistence supporting zero-config embedded `node:sqlite` (`SqliteSkillStore`) and multi-writer PostgreSQL (`PostgresSkillStore` via `pg`) unified behind `AsyncSkillStore` and `createAsyncSkillStoreFromEnv()`, with workspace namespace isolation and idempotent schema upgrades.
- **`packages/worker` (`@skillforge/worker`)**: Isolated child-process boundary (`child_process.fork`) executing deterministic or env-gated live LLM evaluations (`eval-config/3.0.0`) and probing container runtimes (`docker`/`podman`) with timeout enforcement (`SIGKILL` on runaway jobs).
- **`apps/server` (`@skillforge/server`)**: Hono REST API serving workspace-scoped catalog endpoints, static local/GitHub/archive importers, diff computation, lockfile & contract-test endpoints, ephemeral dev Ed25519 keygen, signed package/bundle verification, policy gates, evaluation trend/regression analytics, SBOMs, and compiled `apps/web/dist` assets.
- **`apps/cli` (`@skillforge/cli`)**: Standalone `skillforge` CLI (`validate`, `inspect`, `test`, `policy`, `eval-diff`, `keygen`, `pack`, `verify`, `lock`, `bundle`, `sbom`, `export`, `import`, `diff`, `graph`, `doctor`).

## Modular Extensibility Points

- **Format Parsers** (`packages/core/src/parsers/adapters.ts`): Add new instruction parsers returning `SkillPackage` drafts.
- **Model Adapters** (`packages/core/src/eval/evaluator.ts`): Implement async `ModelAdapter` connectors alongside `DeterministicBuiltInAdapter`, `OpenAICompatibleAdapter`, and `GeminiAdapter` gated by explicit environment variables (`SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`).
- **Store Backends** (`packages/db/src/postgres-store.ts`): Target embedded `SqliteSkillStore` or `PostgresSkillStore` transparently via `DATABASE_URL`.
- **Export Targets** (`packages/core/src/packager/packager.ts`): Add target serializers alongside `skillforge`, `skill-md`, `agents-md`, `cursor`, and `mcp`.
