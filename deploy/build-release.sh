#!/usr/bin/env bash
# 本地与 GitHub Actions 共用的发布包构建脚本
# 支持产出：
#   1. 主机在线部署包（轻量 ~200KB，跨 Python 3.10~3.13）
#   2. 主机纯离线部署包（含 wheelhouse/，适配指定 x86_64 Python 版本）
#   3. Docker 纯离线部署包（含导出的镜像压缩包 + Compose + 一键脚本 + Nginx 模板）
#   4. Docker 可选离线 Nginx 附加包
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

BUILD_HOST_ONLINE=0
BUILD_HOST_OFFLINE=0
BUILD_DOCKER_OFFLINE=0
BUILD_DOCKER_NGINX_OFFLINE=0

VERSION=""
PY_VERSION="3.12"
OUT_DIR="$ROOT_DIR/dist"
PIP_MIRROR=""
IMAGE_ARCHIVE=""
IMAGE_TAG=""
NGINX_ARCHIVE=""

usage() {
  cat <<'EOF'
用法: bash deploy/build-release.sh [选项]

构建目标（至少选一项，可组合）:
  --host-online                  打包轻量主机部署包（目标机在线安装依赖，无需 Git）
  --host-offline                 打包纯离线主机部署包（内置 x86_64 wheelhouse/）
  --docker-offline               打包纯离线 Docker 部署包（需 --image-archive 或本机 Docker）
  --docker-nginx-offline         打包可选离线 Nginx 镜像附加包（需 --nginx-archive）

可选参数:
  --version <标签>               版本号（默认读取 backend/config.py 并加 v 前缀，如 v1.3.0）
  --py-version <主.次>           --host-offline 目标 Python 版本（默认 3.12，如 3.11 / 3.12）
  --out-dir <目录>               输出目录（默认 ./dist）
  --pip-mirror <URL>             下载 wheelhouse 时使用的 PyPI 镜像源
  --image-archive <文件>         预导出的应用 Docker 镜像 .tar.gz 文件路径
  --image-tag <镜像名:标签>      离线包 .env.example 中预填的 JF_IMAGE（默认 jf-logbook:<版本>）
  --nginx-archive <文件>         预导出的 nginx:1.27-alpine 镜像 .tar.gz 文件路径
  -h, --help                     显示帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host-online) BUILD_HOST_ONLINE=1; shift ;;
    --host-offline) BUILD_HOST_OFFLINE=1; shift ;;
    --docker-offline) BUILD_DOCKER_OFFLINE=1; shift ;;
    --docker-nginx-offline) BUILD_DOCKER_NGINX_OFFLINE=1; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --py-version) PY_VERSION="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --pip-mirror) PIP_MIRROR="$2"; shift 2 ;;
    --image-archive) IMAGE_ARCHIVE="$2"; shift 2 ;;
    --image-tag) IMAGE_TAG="$2"; shift 2 ;;
    --nginx-archive) NGINX_ARCHIVE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ERROR] 未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "$BUILD_HOST_ONLINE" -eq 0 && "$BUILD_HOST_OFFLINE" -eq 0 && "$BUILD_DOCKER_OFFLINE" -eq 0 && "$BUILD_DOCKER_NGINX_OFFLINE" -eq 0 ]]; then
  echo "[ERROR] 请至少指定一个构建目标（例如 --host-online 或 --host-offline）。" >&2
  usage
  exit 1
fi

# 探测本机 Python 用于读取版本与调用 pip download
PY_BIN=""
for cand in "$ROOT_DIR/.venv/bin/python" python3.12 python3.11 python3; do
  if [[ -x "$cand" ]] || command -v "$cand" >/dev/null 2>&1; then
    PY_BIN="$cand"
    break
  fi
done
if [[ -z "$PY_BIN" ]]; then
  echo "[ERROR] 未找到可用的 Python 解释器。" >&2
  exit 1
fi

if [[ -z "$VERSION" ]]; then
  APP_VER="$("$PY_BIN" - "$ROOT_DIR/backend/config.py" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
m = re.search(r'^APP_VERSION\s*=\s*"([^"]+)"', text, re.M)
print(m.group(1) if m else "0.0.0")
PY
)"
  VERSION="v${APP_VER}"
fi

[[ -n "$IMAGE_TAG" ]] || IMAGE_TAG="jf-logbook:${VERSION}"
mkdir -p "$OUT_DIR"

WORK_TMP="$(mktemp -d)"
trap 'rm -rf "$WORK_TMP"' EXIT

copy_runtime_app() {
  local dest="$1"
  mkdir -p "$dest/hig/tokens" "$dest/deploy/nginx/certs"
  cp -a "$ROOT_DIR/backend" "$dest/"
  cp -a "$ROOT_DIR/frontend" "$dest/"
  cp -a "$ROOT_DIR/hig/styles" "$dest/hig/"
  cp -a "$ROOT_DIR/hig/tokens/hig-tokens.css" "$dest/hig/tokens/"
  cp -a "$ROOT_DIR/requirements.txt" "$dest/"
  cp -a "$ROOT_DIR/requirements.lock" "$dest/"
  cp -a "$ROOT_DIR/run.sh" "$dest/"
  cp -a "$ROOT_DIR/.env.example" "$dest/"
  cp -a "$ROOT_DIR/README.md" "$dest/"
  cp -a "$ROOT_DIR/deploy/install-host.sh" "$dest/deploy/"
  cp -a "$ROOT_DIR/deploy/jf-logbook.service.tpl" "$dest/deploy/"
  cp -a "$ROOT_DIR/deploy/nginx/jf-logbook.conf" "$dest/deploy/nginx/"
  cp -a "$ROOT_DIR/deploy/nginx/certs/README.txt" "$dest/deploy/nginx/certs/"

  # 清理任何 __pycache__ 或 .pyc 残余
  find "$dest" -type d -name '__pycache__' -exec rm -rf {} + 2>/dev/null || true
  find "$dest" -type f -name '*.py[cod]' -delete 2>/dev/null || true
  chmod +x "$dest/run.sh" "$dest/deploy/install-host.sh"
}

write_host_readme() {
  local dest="$1"
  local mode="$2"
  cat > "$dest/README-DEPLOY.txt" <<EOF
机房巡检手账（JF Inspection Logbook）主机快速部署说明
版本: ${VERSION} | 交付形态: ${mode}

一、推荐部署步骤（请勿解压在 /root 下若使用默认 jf 用户；建议放到 /opt/jf-logbook）
  1. 移动并进入目录：
       sudo mkdir -p /opt/jf-logbook
       sudo cp -a . /opt/jf-logbook/
       cd /opt/jf-logbook
  2. 一键安装并启动（自动识别 wheelhouse/ 离线依赖，无需 Git）：
       sudo bash deploy/install-host.sh
     常用可选参数：
       --port 9000                自定义端口（默认 8080）
       --bind 127.0.0.1           前挂本机 Nginx 时仅监听回环地址
       --data-dir /var/lib/jf     自定义持久化数据目录（升级时传同一目录）
       --pip-mirror <URL>         在线模式指定国内/内网 PyPI 镜像源
       --user root                若必须留在 /root 下运行可传此项

二、常用运维命令
  查看状态: systemctl status jf-logbook
  查看日志: journalctl -u jf-logbook -f
  安全卸载: sudo bash deploy/install-host.sh --uninstall  （保留 data/ 与 .env）

三、Nginx HTTPS 反代模板
  参见 deploy/nginx/jf-logbook.conf，启用 HTTPS 后请在 .env 中设置：
    JF_HOST=127.0.0.1
    JF_COOKIE_SECURE=1
    JF_PROXY_HEADERS=1
    JF_FORWARDED_ALLOW_IPS=127.0.0.1
EOF
}

# ==================== 1. 主机在线发布包 ====================
if [[ "$BUILD_HOST_ONLINE" -eq 1 ]]; then
  STAGE="$WORK_TMP/jf-logbook-host-${VERSION}"
  copy_runtime_app "$STAGE"
  write_host_readme "$STAGE" "主机在线包（跨 Python 3.10~3.13）"
  ARCHIVE="$OUT_DIR/jf-logbook-host-online-${VERSION}.tar.gz"
  tar -czf "$ARCHIVE" -C "$WORK_TMP" "jf-logbook-host-${VERSION}"
  echo "[OK] 已生成主机在线发布包: $ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
fi

# ==================== 2. 主机纯离线发布包（含 wheelhouse/） ====================
if [[ "$BUILD_HOST_OFFLINE" -eq 1 ]]; then
  PY_TAG="py${PY_VERSION//./}"
  STAGE="$WORK_TMP/jf-logbook-host-${PY_TAG}-${VERSION}"
  copy_runtime_app "$STAGE"
  mkdir -p "$STAGE/wheelhouse"

  LOCAL_PY_MINOR="$("$PY_BIN" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  LOCAL_ARCH="$(uname -m)"

  PIP_DL_ARGS=(download --dest "$STAGE/wheelhouse" --only-binary=:all:)
  if [[ -n "$PIP_MIRROR" ]]; then
    PIP_DL_ARGS+=(--index-url "$PIP_MIRROR")
  fi

  # 目标 Python 版本与当前一致且本机为 x86_64 Linux 时直接下载；跨版本时显式指定 manylinux 平台与 ABI
  if [[ "$PY_VERSION" != "$LOCAL_PY_MINOR" || "$LOCAL_ARCH" != "x86_64" ]]; then
    PIP_DL_ARGS+=(
      --platform manylinux_2_28_x86_64
      --platform manylinux2014_x86_64
      --platform manylinux_2_17_x86_64
      --platform linux_x86_64
      --implementation cp
      --python-version "$PY_VERSION"
    )
  fi

  echo "[INFO] 正在拉取 Python ${PY_VERSION} (x86_64) 离线 wheelhouse..."
  if ! "$PY_BIN" -m pip "${PIP_DL_ARGS[@]}" -r "$ROOT_DIR/requirements.lock"; then
    echo "[WARN] requirements.lock 存在不匹配 Python ${PY_VERSION} 的锁定包，改用 requirements.txt 下载离线 wheelhouse..." >&2
    rm -f "$STAGE/wheelhouse"/* "$STAGE/requirements.lock"
    "$PY_BIN" -m pip "${PIP_DL_ARGS[@]}" -r "$ROOT_DIR/requirements.txt"
  fi

  write_host_readme "$STAGE" "主机纯离线包（Python ${PY_VERSION} x86_64，含 wheelhouse）"
  ARCHIVE="$OUT_DIR/jf-logbook-host-offline-${PY_TAG}-amd64-${VERSION}.tar.gz"
  tar -czf "$ARCHIVE" -C "$WORK_TMP" "jf-logbook-host-${PY_TAG}-${VERSION}"
  echo "[OK] 已生成主机离线发布包: $ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
fi

# ==================== 3. Docker 纯离线发布包 ====================
if [[ "$BUILD_DOCKER_OFFLINE" -eq 1 ]]; then
  if [[ -z "$IMAGE_ARCHIVE" || ! -f "$IMAGE_ARCHIVE" ]]; then
    echo "[ERROR] --docker-offline 需要通过 --image-archive 指定预导出的镜像 .tar.gz 文件。" >&2
    exit 1
  fi

  STAGE="$WORK_TMP/jf-logbook-docker-${VERSION}"
  mkdir -p "$STAGE/image" "$STAGE/deploy/nginx/certs" "$STAGE/data"
  cp -a "$IMAGE_ARCHIVE" "$STAGE/image/jf-logbook-${VERSION}-amd64.tar.gz"
  cp -a "$ROOT_DIR/docker-compose.yml" "$STAGE/"
  cp -a "$ROOT_DIR/deploy/deploy-docker.sh" "$STAGE/deploy-docker.sh"
  cp -a "$ROOT_DIR/deploy/nginx/docker-nginx.conf" "$STAGE/deploy/nginx/"
  cp -a "$ROOT_DIR/deploy/nginx/jf-logbook.conf" "$STAGE/deploy/nginx/"
  cp -a "$ROOT_DIR/deploy/nginx/certs/README.txt" "$STAGE/deploy/nginx/certs/"
  cp -a "$ROOT_DIR/README.md" "$STAGE/"
  chmod +x "$STAGE/deploy-docker.sh"

  # 离线包内的 .env.example 预先指向本次导入的本地镜像标签，做到零修改开箱即用
  "$PY_BIN" - "$ROOT_DIR/.env.example" "$STAGE/.env.example" "$IMAGE_TAG" <<'PY'
import re, sys
src, dst, tag = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(src, encoding="utf-8").read()
text = re.sub(r'^JF_IMAGE=.*$', f'JF_IMAGE={tag}', text, flags=re.M)
open(dst, "w", encoding="utf-8").write(text)
PY

  cat > "$STAGE/README-DEPLOY.txt" <<EOF
机房巡检手账（JF Inspection Logbook）Docker 纯离线部署说明
版本: ${VERSION} | 架构: linux/amd64 | 预置镜像标签: ${IMAGE_TAG}

一、一键导入并启动（无需外网、无需 Git）
  1. 可选：按需修改配置（首次运行脚本也会自动从 .env.example 生成 .env）
       cp .env.example .env && chmod 600 .env
  2. 一键导入离线镜像、启动容器并做健康探活：
       bash deploy-docker.sh

二、可选：纯离线启用内置 Nginx HTTPS 反向代理
  1. 将同期发布的 jf-logbook-docker-nginx-offline-amd64-${VERSION}.tar.gz 解压到本目录
     （会将 image/nginx-1.27-alpine-amd64.tar.gz 放入 image/）
  2. 将证书放入 deploy/nginx/certs/fullchain.pem 与 privkey.pem
  3. 在 .env 中设置：
       JF_COOKIE_SECURE=1
       JF_PROXY_HEADERS=1
       JF_FORWARDED_ALLOW_IPS=172.16.0.0/12,10.0.0.0/8,192.168.0.0/16,127.0.0.1
  4. 运行：
       bash deploy-docker.sh --with-nginx

三、常用运维命令
  查看状态与日志: bash deploy-docker.sh --status
  停止服务(保数据): bash deploy-docker.sh --down
  升级版本: 解压新版包覆盖脚本与 image/ 目录（保留原有 .env 与 data/）后重跑 bash deploy-docker.sh
EOF

  ARCHIVE="$OUT_DIR/jf-logbook-docker-offline-amd64-${VERSION}.tar.gz"
  tar -czf "$ARCHIVE" -C "$WORK_TMP" "jf-logbook-docker-${VERSION}"
  echo "[OK] 已生成 Docker 离线发布包: $ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
fi

# ==================== 4. Docker 可选离线 Nginx 附加包 ====================
if [[ "$BUILD_DOCKER_NGINX_OFFLINE" -eq 1 ]]; then
  if [[ -z "$NGINX_ARCHIVE" || ! -f "$NGINX_ARCHIVE" ]]; then
    echo "[ERROR] --docker-nginx-offline 需要通过 --nginx-archive 指定 nginx 镜像 .tar.gz 文件。" >&2
    exit 1
  fi
  STAGE="$WORK_TMP/nginx-addon"
  mkdir -p "$STAGE/image"
  cp -a "$NGINX_ARCHIVE" "$STAGE/image/nginx-1.27-alpine-amd64.tar.gz"
  ARCHIVE="$OUT_DIR/jf-logbook-docker-nginx-offline-amd64-${VERSION}.tar.gz"
  tar -czf "$ARCHIVE" -C "$STAGE" "image/nginx-1.27-alpine-amd64.tar.gz"
  echo "[OK] 已生成 Docker Nginx 离线附加包: $ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
fi
