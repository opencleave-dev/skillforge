# Contributing to SkillForge

Thank you for helping make AI-agent skills portable, testable, and safe to distribute.

## Prerequisites

- Node.js `>=22.13.0` (verified on Node `v26.14.0` with built-in `node:sqlite`)
- `pnpm` `>=10` (`pnpm@12.25.1` pinned in `package.json`)
- Optional: Docker or Podman for isolated container sandbox runs (SkillForge automatically operates in `static-only` mode when absent)

## Local Setup

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:e2e
```

## Architecture Rules

1. Keep `@skillforge/core` browser-safe at `.` (`src/index.ts`) and place Node filesystem / child-process APIs in `@skillforge/core/node` (`src/node.ts`).
2. Never execute imported skill scripts on the host during static analysis, import, or validation.
3. Update `packages/core/schemas/skillforge-package.schema.json` alongside `SKILLFORGE_PACKAGE_JSON_SCHEMA` in `packages/core/src/schema/validator.ts` whenever changing manifest fields.
4. Add unit or adversarial tests under `packages/*/tests/` or `apps/*/tests/` for every behavioral change or security rule.
5. Use Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
