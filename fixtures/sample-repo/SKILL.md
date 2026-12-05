---
id: api-idempotency-guard
name: API Idempotency Guard
version: 1.1.0
category: security
license: MIT
author: Acme Platform Team
description: Audits payment mutation endpoints for idempotency-key enforcement, replay safety, and structured error envelopes.
tags: [payments, idempotency, api, security]
---

# API Idempotency Guard

## When to Use

- Reviewing or adding any POST/PATCH payment mutation handler.
- Auditing retry behavior and duplicate-charge protection.

## Anti-Patterns

- Generating non-deterministic idempotency keys inside retries.
- Logging raw cardholder tokens or secret API keys.

## Procedure

1. Read route handlers under `src/routes/` via `fs.read`.
2. Confirm every mutating endpoint validates an `Idempotency-Key` header.
3. Verify Vitest regression coverage exists via `vitest` before opening PR.
