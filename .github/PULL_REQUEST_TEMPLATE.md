## Summary

Describe the change, motivation, and any relevant architectural context or ADR references.

## Verification Checklist

- [ ] `pnpm format:check` passes
- [ ] `pnpm lint` passes with zero errors
- [ ] `pnpm typecheck` passes across all workspace packages
- [ ] `pnpm build` succeeds cleanly
- [ ] `pnpm test` passes (including unit, adversarial, worker, API, and CLI tests)
- [ ] `pnpm test:e2e` passes (for UI or server changes)

## Security & Compatibility Checks

- [ ] No imported or untrusted scripts are executed on the host
- [ ] `@skillforge/core` default export (`.`) remains browser-safe (no `node:*` imports)
- [ ] Manifest JSON Schema (`packages/core/schemas/skillforge-package.schema.json`) and validator stay synchronized
- [ ] No `.env`, secrets, tokens, or `*.db` artifacts included
