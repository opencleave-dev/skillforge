# Antigravity Project Instructions

Refer to `AGENTS.md` at the repository root and `docs/architecture.md` before modifying packages, schemas, or security rules.

Key reminders:

- Build backend packages (`pnpm build`) before running `pnpm test` because worker/CLI subprocess tests execute compiled `dist/` entrypoints.
- Maintain strict synchronization between `packages/core/schemas/skillforge-package.schema.json` and `SKILLFORGE_PACKAGE_JSON_SCHEMA` in `packages/core/src/schema/validator.ts`.
- Never execute imported repository scripts or weaken adversarial security tests.
