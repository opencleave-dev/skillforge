# AGENTS.md — Project Instructions for Coding Agents

Welcome to **SkillForge** (_"Build, test, and ship agent skills like software."_).

## Workspace Map

- `packages/core` (`@skillforge/core`): Pure browser-safe domain logic (`src/index.ts`) and Node FS/sandbox adapters (`src/node.ts`). Official manifest JSON Schema lives at `packages/core/schemas/skillforge-package.schema.json`.
- `packages/db` (`@skillforge/db`): Embedded SQLite store using built-in `node:sqlite` (`DatabaseSync`), plus optional `PostgresSkillStore` (`pg`) selected when `DATABASE_URL` is configured, with `workspaces` namespace isolation.
- `packages/worker` (`@skillforge/worker`): Isolated `child_process.fork` evaluation boundary supporting deterministic built-in and env-gated LLM adapters (`eval-config/3.0.0`).
- `apps/server` (`@skillforge/server`): Hono REST API + static web host.
- `apps/cli` (`@skillforge/cli`): `skillforge` CLI (`validate`, `inspect`, `test`, `policy`, `eval-diff`, `keygen`, `pack`, `verify`, `lock`, `bundle`, `sbom`, `export`, `import`, `diff`, `graph`, `doctor`).
- `apps/web` (`@skillforge/web`): React 19 + Vite 8 + Tailwind CSS v4 dashboard.
- `fixtures/`: Bundled `sample-repo` and `adversarial` security test fixtures.

## Safety & Verification Invariants

1. **Never execute untrusted skill scripts on the host.** Static analysis and `static-only` mode must remain the safe fallback whenever Docker/Podman is unavailable.
2. **Keep `@skillforge/core` browser-safe** at its default export `.` — do not import `node:*` modules outside `packages/core/src/node.ts`.
3. **Always run verification after changes:**
   ```bash
   pnpm build
   pnpm typecheck
   pnpm lint
   pnpm format:check
   pnpm test
   ```
   When changing UI or server behavior, also run `pnpm test:e2e`.
4. **Never commit `.env`, secrets, or `data/*.db` files.**
