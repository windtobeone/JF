#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export JF_HOST="${JF_HOST:-0.0.0.0}"
export JF_PORT="${JF_PORT:-8080}"

exec "$ROOT_DIR/.venv/bin/uvicorn" backend.main:app \
  --app-dir "$ROOT_DIR" \
  --host "$JF_HOST" \
  --port "$JF_PORT"
