# SkillForge V2 Plan & Acceptance Checklist

> **Version Target:** `0.2.0`  
> **Theme:** Cryptographic provenance, pluggable live LLM evaluation, multi-writer PostgreSQL readiness, and workspace lockfiles.

## 1. V2 Engineering Scope

1. **Ed25519 Package Signing & Provenance Verification (`@skillforge/core`, CLI, API, Web UI)**
   - WebCrypto `Ed25519` key generation (`generateSigningKeyPair`), detached archive signature (`SIGNATURE.ed25519.json` signing `CHECKSUMS.sha256`), key fingerprint (`sha256` of SPKI public key), and strict verification on unpack (`signatureVerified`, `signerFingerprint`, `signatureErrors`).
   - CLI commands: `skillforge keygen`, `skillforge pack --sign <privKey.pem>`, `skillforge verify <archive.zip> [--pubkey <pubKey.pem>]`.
   - Web UI: Sign & verify workflow inside `ExportModal` and `ImportView`, clearly separating ephemeral dev keypairs from production key management.

2. **Live Async Model Adapter Runtime + Budget Controls (`@skillforge/core`, `@skillforge/worker`, `@skillforge/db`, Web UI)**
   - Upgrade `ModelAdapter` with async execution (`evaluateInstructionResponseAsync` & `evaluateSkillPackageAsync`), strict per-run output character limits (`maxOutputChars`), request timeouts (`AbortSignal.timeout`), and zero-mock honesty.
   - Implement real `OpenAICompatibleAdapter` and `GeminiAdapter` clients over `fetch` activated strictly when `SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`, and `SKILLFORGE_LLM_MODEL` are configured.
   - Evaluation trend analytics: `GET /api/evaluations/trends` and SVG `EvaluationTrendChart` inside `EvalLabView`.

3. **PostgreSQL Store Adapter & Environment Store Factory (`@skillforge/db`)**
   - Implement `PostgresSkillStore` (`pg@8.23.1`) with parameterized SQL queries and `POSTGRES_MIGRATIONS` implementing `AsyncSkillStore`, plus `createAsyncSkillStoreFromEnv()` auto-selecting PostgreSQL when `DATABASE_URL` begins with `postgres://` or `postgresql://` and defaulting to `SqliteSkillStore` wrapped via `wrapSyncStoreAsAsync`.
   - Unit-test `PostgresSkillStore` queries & transactional `BEGIN`/`COMMIT`/`ROLLBACK` semantics against an in-process `PgPoolLike` test harness.

4. **Transitive Lockfile Bundling & Live Contract Playground (`@skillforge/core`, API, CLI, Web UI)**
   - Deterministic `skillforge.lock.json` generator resolving a skill's full transitive dependency closure (`resolveSkillLockfile`), checking for cycles/conflicts, and serving/writing locked manifests (`skillforge lock <target>` + `GET /api/skills/:id/lock`).
   - Interactive **Contract Playground** validating live JSON payloads against `contracts.inputSchema` (`testSkillInputContract` + `generateSampleContractInput` + `POST /api/skills/:id/contract-test`).

## 2. Acceptance Checklist

- [x] Ed25519 signing, tamper/wrong-key rejection, and verification tested across core, server, CLI, and browser UI.
- [x] `OpenAICompatibleAdapter` and `GeminiAdapter` tested with mocked HTTP transport, timeouts, and strict env-var gating without fabricating unconfigured AI runs.
- [x] `PostgresSkillStore` (`AsyncSkillStore`) + `createAsyncSkillStoreFromEnv()` implemented and verified via parameterized query and rollback tests.
- [x] `skillforge.lock.json` dependency closure generator + cycle/conflict guard tested in core, API, and CLI (`keygen`, `verify`, `lock`).
- [x] V2 Web UI features (Ed25519 signing/verification UI, Evaluation Trend SVG chart, Contract Playground, Lockfile export) covered by Playwright E2E and screenshots updated.
- [x] Full local verification gate (`pnpm format:check`, `pnpm lint`, `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`) passing at `v0.2.0` (GitHub Actions CI verified post-push).
