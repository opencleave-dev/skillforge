# ADR 0001: pnpm TypeScript Monorepo and Built-In `node:sqlite`

## Status

Accepted

## Context

SkillForge needs strict separation between core domain logic, database persistence, isolated evaluation workers, API server, CLI, and React dashboard while remaining effortless to install and run from a clean clone across Windows, macOS, and Linux without requiring external database daemons or C++ native build toolchains.

## Decision

- Use a `pnpm` workspace monorepo (`packages/core`, `packages/db`, `packages/worker`, `apps/server`, `apps/cli`, `apps/web`).
- Keep `@skillforge/core` default export browser-safe and isolate Node FS/child_process helpers behind `@skillforge/core/node`.
- Use Node's built-in `node:sqlite` (`DatabaseSync`) behind a `SkillStore` interface in `@skillforge/db`.

## Consequences & Rollback

- Zero native `node-gyp` build failures on Node 22.13+/26.
- Durable single-file relational storage (`data/skillforge.db`) with WAL mode and foreign-key constraints.
- Implementing a PostgreSQL store later requires only adding a `PostgresSkillStore` implementing `SkillStore` without modifying core or frontend code.
