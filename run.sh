#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 若存在 .env 且当前环境未预设对应变量，则自动加载
if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

export JF_HOST="${JF_HOST:-0.0.0.0}"
export JF_PORT="${JF_PORT:-8080}"
export TZ="${TZ:-Asia/Shanghai}"

UVICORN_BIN="$ROOT_DIR/.venv/bin/uvicorn"
if [[ ! -x "$UVICORN_BIN" ]]; then
  echo "[ERROR] 未找到虚拟环境中的 uvicorn ($UVICORN_BIN)，请先执行 deploy/install-host.sh 或安装依赖。" >&2
  exit 1
fi

ARGS=(
  backend.main:app
  --app-dir "$ROOT_DIR"
  --host "$JF_HOST"
  --port "$JF_PORT"
  --workers 1
)

case "${JF_PROXY_HEADERS:-0}" in
  1|true|TRUE|yes|YES|on|ON)
    ARGS+=(--proxy-headers --forwarded-allow-ips "${JF_FORWARDED_ALLOW_IPS:-127.0.0.1}")
    ;;
esac

exec "$UVICORN_BIN" "${ARGS[@]}"
