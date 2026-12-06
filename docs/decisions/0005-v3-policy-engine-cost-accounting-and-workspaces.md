# ADR 0005: V3 Policy Engine, Token Cost Accounting, Workspace Scopes, and Release Bundles

## Status

Accepted

## Context

V2 delivered Ed25519 package signing, async OpenAI-compatible and Gemini adapters, PostgreSQL support, transitive dependency lockfiles, and a live contract playground. Enterprise release pipelines now need enforceable compliance gates prior to export, empirical evaluation regression & token cost tracking, multi-skill release bundles with `in-toto`-shaped provenance statements, and workspace namespace isolation.

## Decision

- **Declarative Policy Profiles (`policy-engine.ts`)**: Evaluate skills deterministically against explicit policy profiles (`strict-enterprise`, `standard-team`, `permissive-oss`) using manifest permissions, license allowlists, security tests, latest evaluation scores, and graph health without external policy daemons.
- **Honest Usage & Cost Telemetry**: Parse provider-returned token counts on live LLM responses and apply published reference rates only when `adapterMode === "llm-configured"`, reporting `costMethod: "zero-local"` cleanly for deterministic built-in evaluations.
- **Idempotent `workspace_id` Scopes**: Default all existing and seeded skills to `workspace_id = "default"` with non-destructive `ALTER TABLE ... ADD COLUMN` / `ADD COLUMN IF NOT EXISTS` migrations across SQLite and PostgreSQL so existing databases upgrade seamlessly without re-creating files.
- **Portable Transitive Bundles + `in-toto` Statements**: Bundle locked dependency closures and Ed25519-signed `in-toto` provenance predicates in pure browser-safe TypeScript, avoiding mandatory online OIDC/Rekor network calls in air-gapped CI environments.

## Consequences & Rollback

- Single-workspace callers require zero changes (`workspaceId` defaults to `"default"`).
- `AsyncSkillStore` methods remain backward-compatible with optional `workspaceId` parameters.
