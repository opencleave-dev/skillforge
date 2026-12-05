# ADR 0004: V2 Ed25519 Attestations, Live Model Adapters, and PostgreSQL Store Path

## Status

Accepted

## Context

V1 established deterministic evaluation, checksummed `.skillpack.zip` archives, and zero-config `node:sqlite` storage. Teams adopting SkillForge in shared CI/CD pipelines need verifiable cryptographic authorship, opt-in live model benchmarking with strict budget limits, dependency closure lockfiles, and an explicit PostgreSQL storage backend.

## Decision

- **Ed25519 via WebCrypto**: Sign `CHECKSUMS.sha256` into `SIGNATURE.ed25519.json` using standard WebCrypto Ed25519 SPKI/PKCS8 PEM keys without native crypto dependencies.
- **Async Live Adapters with Explicit Env Opt-In**: Keep `DeterministicBuiltInAdapter` as the default; enable `OpenAICompatibleAdapter` or `GeminiAdapter` only when `SKILLFORGE_LLM_PROVIDER` and `SKILLFORGE_LLM_API_KEY` are explicitly configured, enforcing timeout and character caps.
- **PostgreSQL `SkillStore`**: Implement `PostgresSkillStore` using `pg` behind the existing `SkillStore` interface and select it via `createSkillStoreFromEnv()` when `DATABASE_URL` targets Postgres.

## Consequences & Rollback

- Signed packages remain backward-compatible with V1 checksum verification.
- Single-node SQLite remains the zero-config default when `DATABASE_URL` is unset.
