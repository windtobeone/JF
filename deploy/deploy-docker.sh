#!/usr/bin/env bash
# Docker 一键部署 / 升级脚本（自动兼容离线镜像包与在线 GHCR 拉取）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 支持放于项目根目录（离线包内）或 deploy/ 子目录下运行
if [[ -f "$SCRIPT_DIR/docker-compose.yml" ]]; then
  WORK_DIR="$SCRIPT_DIR"
elif [[ -f "$SCRIPT_DIR/../docker-compose.yml" ]]; then
  WORK_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
else
  echo "[ERROR] 未找到 docker-compose.yml，请在部署包根目录执行本脚本。" >&2
  exit 1
fi

WITH_NGINX=0
NO_PULL=0
ACTION="up"

usage() {
  cat <<'EOF'
用法: bash deploy-docker.sh [选项]

选项:
  --with-nginx    同时启用内置 Nginx HTTPS 反向代理（需提前放入 deploy/nginx/certs/ 证书）
  --no-pull       在线模式下跳过 docker compose pull
  --down          停止并移除容器（保留 ./data 与 .env）
  --status        查看容器状态与最近日志
  -h, --help      显示帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-nginx) WITH_NGINX=1; shift ;;
    --no-pull) NO_PULL=1; shift ;;
    --down) ACTION="down"; shift ;;
    --status) ACTION="status"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ERROR] 未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

# 探测 docker compose 命令
if ! command -v docker >/dev/null 2>&1; then
  echo "[ERROR] 未检测到 docker 命令，请先在目标主机安装 Docker Engine。" >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "[ERROR] 未检测到 docker compose 插件或 docker-compose 命令。" >&2
  exit 1
fi

cd "$WORK_DIR"

COMPOSE_ARGS=()
if [[ "$WITH_NGINX" -eq 1 ]]; then
  COMPOSE_ARGS+=(--profile nginx)
fi

if [[ "$ACTION" == "down" ]]; then
  "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" down
  echo "[OK] 容器已停止（./data 数据目录与 .env 已保留）。"
  exit 0
fi

if [[ "$ACTION" == "status" ]]; then
  "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" ps
  echo "--- 最近日志 ---"
  "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" logs --tail=20
  exit 0
fi

# 1. 初始化 .env（绝不覆盖已有配置）
if [[ ! -f "$WORK_DIR/.env" ]]; then
  if [[ -f "$WORK_DIR/.env.example" ]]; then
    cp "$WORK_DIR/.env.example" "$WORK_DIR/.env"
    chmod 600 "$WORK_DIR/.env"
    echo "[INFO] 已从 .env.example 生成 .env（权限 600），可按需修改端口或密码。"
  else
    echo "[WARN] 未找到 .env 或 .env.example，将使用默认环境变量启动。"
  fi
else
  echo "[INFO] 检测到已有 .env，保留现有配置。"
fi

# 安全读取端口配置用于探活
JF_PORT="8080"
JF_BIND_IP="0.0.0.0"
if [[ -f "$WORK_DIR/.env" ]]; then
  val_port="$(grep -E '^JF_PORT=' "$WORK_DIR/.env" | tail -n1 | cut -d= -f2- | tr -d '"\r' || true)"
  val_bind="$(grep -E '^JF_BIND_IP=' "$WORK_DIR/.env" | tail -n1 | cut -d= -f2- | tr -d '"\r' || true)"
  [[ -n "$val_port" ]] && JF_PORT="$val_port"
  [[ -n "$val_bind" ]] && JF_BIND_IP="$val_bind"
fi

# 2. 检查 HTTPS 证书（仅启用 --with-nginx 时）
if [[ "$WITH_NGINX" -eq 1 ]]; then
  CERT_DIR="$WORK_DIR/deploy/nginx/certs"
  if [[ ! -f "$CERT_DIR/fullchain.pem" || ! -f "$CERT_DIR/privkey.pem" ]]; then
    echo "[ERROR] 启用 --with-nginx 需要先放置证书文件：" >&2
    echo "        $CERT_DIR/fullchain.pem" >&2
    echo "        $CERT_DIR/privkey.pem" >&2
    exit 1
  fi
fi

# 3. 准备数据目录
mkdir -p "$WORK_DIR/data/uploads"

# 4. 自动检测离线镜像包；无离线镜像时按需 pull
LOADED_OFFLINE=0
if [[ -d "$WORK_DIR/image" ]]; then
  shopt -s nullglob
  for archive in "$WORK_DIR/image"/*.tar.gz "$WORK_DIR/image"/*.tar; do
    echo "[INFO] 正在导入离线镜像: $(basename "$archive") ..."
    docker load -i "$archive"
    LOADED_OFFLINE=1
  done
  shopt -u nullglob
fi

if [[ "$LOADED_OFFLINE" -eq 0 && "$NO_PULL" -eq 0 ]]; then
  echo "[INFO] 未检测到本地离线镜像包，正在从镜像仓库拉取..."
  "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" pull
fi

# 5. 启动或平滑升级容器
echo "[INFO] 正在启动服务..."
"${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" up -d

# 6. 健康探活
PROBE_HOST="127.0.0.1"
if [[ "$JF_BIND_IP" != "0.0.0.0" && "$JF_BIND_IP" != "127.0.0.1" && -n "$JF_BIND_IP" ]]; then
  PROBE_HOST="$JF_BIND_IP"
fi
HEALTH_URL="http://${PROBE_HOST}:${JF_PORT}/api/health"
echo "[INFO] 等待服务就绪 ($HEALTH_URL)..."

READY=0
for _ in $(seq 1 30); do
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
      READY=1
      break
    fi
  elif command -v python3 >/dev/null 2>&1; then
    if python3 -c "import urllib.request; urllib.request.urlopen('$HEALTH_URL', timeout=2).read()" >/dev/null 2>&1; then
      READY=1
      break
    fi
  else
    if docker inspect --format='{{.State.Health.Status}}' jf-logbook 2>/dev/null | grep -q '^healthy$'; then
      READY=1
      break
    fi
  fi
  sleep 1
done

if [[ "$READY" -eq 1 ]]; then
  echo "[OK] 机房巡检手账已启动并通过健康检查！"
  echo "     访问地址: http://<本机IP>:${JF_PORT}"
  if [[ "$WITH_NGINX" -eq 1 ]]; then
    echo "     HTTPS 入口: https://<域名或本机IP>"
  fi
else
  echo "[WARN] 30 秒内未收到健康检查成功响应，请检查日志：" >&2
  "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" logs --tail=30 >&2
  exit 1
fi

