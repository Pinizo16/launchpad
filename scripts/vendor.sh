#!/usr/bin/env bash
# Regenera app/vendor (librerías de terceros del visor/intérprete). Necesita Node ≥ 22.13 (npm), Bun y acceso a npm.
# Pyodide (Python) NO se incluye: pesa ~12 MB; ver scripts/vendor-pyodide.sh.
set -euo pipefail
cd "$(dirname "$0")/vendor"
if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
bun build.ts
