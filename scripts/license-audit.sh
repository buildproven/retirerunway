#!/usr/bin/env bash
set -euo pipefail

# Keep the scanner status separate from the validator status. Command
# substitution exits under `set -e` when the scan fails, so a partial
# or failed scan cannot be reported as a clean audit.
AUDIT_JSON="$(node scripts/license-scan.js)"
printf '%s' "$AUDIT_JSON" | node scripts/license-audit.js
