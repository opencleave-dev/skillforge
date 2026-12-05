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

- **`packages/core` (`@skillforge/core`)**: Pure TypeScript engine exported via browser-safe `.` (`src/index.ts`) and Node FS/process adapters `./node` (`src/node.ts`).
- **`packages/db` (`@skillforge/db`)**: Relational SQLite store using Node's built-in `node:sqlite` (`DatabaseSync`). Exposes the `SkillStore` interface so teams needing multi-writer cloud deployments can implement a PostgreSQL adapter behind `DATABASE_URL` without altering API or UI layers.
- **`packages/worker` (`@skillforge/worker`)**: Isolated child-process boundary (`child_process.fork`) executing deterministic evaluations and probing container runtimes (`docker`/`podman`) with timeout enforcement (`SIGKILL` on runaway jobs).
- **`apps/server` (`@skillforge/server`)**: Hono REST API serving validated catalog endpoints, static local/GitHub/archive importers, diff computation, package packing/verification, and compiled `apps/web/dist` assets.
- **`apps/cli` (`@skillforge/cli`)**: Standalone `skillforge` CLI (`validate`, `inspect`, `test`, `pack`, `export`, `import`, `graph`, `doctor`).

## Modular Extensibility Points

- **Format Parsers** (`packages/core/src/parsers/adapters.ts`): Add new instruction parsers returning `SkillPackage` drafts.
- **Model Adapters** (`packages/core/src/eval/evaluator.ts`): Implement `ModelAdapter` for external LLM providers gated by explicit environment variables (`SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`).
- **Export Targets** (`packages/core/src/packager/packager.ts`): Add target serializers alongside `skillforge`, `skill-md`, `agents-md`, `cursor`, and `mcp`.
