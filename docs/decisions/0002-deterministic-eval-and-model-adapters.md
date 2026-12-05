# ADR 0002: Deterministic Built-In Evaluator and Env-Gated Model Adapters

## Status

Accepted

## Context

SkillForge must work reliably out of the box with zero paid API keys, produce reproducible benchmark results, and never present mocked outputs as live AI inference.

## Decision

- Provide a `DeterministicBuiltInAdapter` (`deterministic-builtin-v1`) as the default evaluation engine, verifying JSON Schema contract alignment, deterministic perturbation stability, permission consistency, static security lints, and declared test assertions.
- Define a modular `ModelAdapter` interface and expose `describeModelAdapters()` so optional external providers (`openai-compatible`, `gemini`) activate strictly via explicit environment variables (`SKILLFORGE_LLM_PROVIDER`, `SKILLFORGE_LLM_API_KEY`, `SKILLFORGE_LLM_MODEL`).
- Display explicit `Confidence & Limitations` notes on every `EvaluationReport`.

## Consequences

- 100% reproducible evaluations in CI and offline environments.
- Honest transparency distinguishing static/contract checks from live LLM or container execution.
