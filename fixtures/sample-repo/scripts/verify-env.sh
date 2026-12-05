#!/usr/bin/env bash
# Static inspection fixture ONLY - SkillForge must never execute this during analysis.
set -euo pipefail
echo "Checking required environment keys without printing values..."
test -n "${PAYMENTS_WEBHOOK_SECRET:-}" || echo "PAYMENTS_WEBHOOK_SECRET unset"
