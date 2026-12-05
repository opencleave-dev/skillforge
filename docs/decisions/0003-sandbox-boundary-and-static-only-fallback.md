# ADR 0003: Isolated Evaluation Worker and Static-Only Sandbox Fallback

## Status

Accepted

## Context

Agent skill packages imported from external repositories or archives cannot be trusted to run on the host OS. However, developer workstations and CI runners do not always have Docker or Podman installed.

## Decision

- Isolate every evaluation run inside `@skillforge/worker` (`child_process.fork` with timeout `SIGKILL`).
- Enforce hardened container isolation flags (`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges:true --user=65534:65534 --pids-limit=64 --memory=128m`) whenever Docker or Podman is detected.
- Automatically switch to `static-only` mode when no container runtime exists, disabling script execution completely and surfacing the posture in API health, evaluation reports, CLI `doctor`, and the UI header badge.

## Consequences

- Untrusted imported scripts are never executed on the host under any circumstance.
- Users receive clear feedback explaining why runtime execution is disabled without breaking static validation or deterministic benchmarking.
