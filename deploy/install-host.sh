#!/usr/bin/env bash
# 机房巡检手账（JF Inspection Logbook）通用 Linux 主机一键安装 / 升级 / 卸载脚本
# 自动支持离线 wheelhouse/ 安装与在线安装，重复执行升级自动保留 .env 与 data/
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

SERVICE_NAME="jf-logbook"
RUN_USER="jf"
BIND_HOST=""
PORT=""
DATA_DIR=""
PYTHON_BIN=""
PIP_MIRROR=""
NO_START=0
UNINSTALL=0

usage() {
  cat <<'EOF'
用法: sudo bash deploy/install-host.sh [选项]

选项:
  --port <端口>           监听端口（首次安装默认 8080；升级未指定时沿用 .env）
  --bind <地址>           监听地址（首次安装默认 0.0.0.0；前挂本机 Nginx 建议 127.0.0.1）
  --user <用户名>         运行服务的系统用户（默认自动创建无登录用户 jf；可传 root）
  --data-dir <目录>       持久化数据目录（默认 <当前目录>/data）
  --python <路径>         指定 Python 3.10+ 可执行文件（默认自动探测）
  --pip-mirror <URL>      在线安装时指定 PyPI 镜像源（如清华源）
  --service-name <名称>   systemd 服务名（默认 jf-logbook）
  --no-start              仅安装虚拟环境与服务文件，不立即启动
  --uninstall             停止并卸载 systemd 服务（保留 .env 与 data/ 数据）
  -h, --help              显示帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --bind) BIND_HOST="$2"; shift 2 ;;
    --user) RUN_USER="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --python) PYTHON_BIN="$2"; shift 2 ;;
    --pip-mirror) PIP_MIRROR="$2"; shift 2 ;;
    --service-name) SERVICE_NAME="$2"; shift 2 ;;
    --no-start) NO_START=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ERROR] 未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "[ERROR] 请使用 root 或 sudo 运行本脚本：sudo bash deploy/install-host.sh" >&2
  exit 1
fi

UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

# ==================== 卸载模式 ====================
if [[ "$UNINSTALL" -eq 1 ]]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl stop "${SERVICE_NAME}.service" 2>/dev/null || true
    systemctl disable "${SERVICE_NAME}.service" 2>/dev/null || true
  fi
  if [[ -f "$UNIT_FILE" ]]; then
    rm -f "$UNIT_FILE"
    command -v systemctl >/dev/null 2>&1 && systemctl daemon-reload || true
    echo "[OK] 已移除 systemd 服务：$UNIT_FILE"
  else
    echo "[INFO] 未检测到 $UNIT_FILE，无需删除。"
  fi
  echo "[INFO] 数据目录 (data/) 与配置文件 (.env) 已安全保留，未做删除。"
  exit 0
fi

# ==================== 1. 校验核心运行时文件 ====================
if [[ ! -f "$INSTALL_DIR/backend/main.py" || ! -f "$INSTALL_DIR/deploy/jf-logbook.service.tpl" ]]; then
  echo "[ERROR] 当前目录 ($INSTALL_DIR) 缺少应用代码或服务模板，请在发布包或项目根目录运行。" >&2
  exit 1
fi

# 检查父目录遍历权限（常见坑：解压在 /root 下但用非 root 用户 jf 启动）
if [[ "$RUN_USER" != "root" && "$INSTALL_DIR" == /root* ]]; then
  echo "[ERROR] 检测到部署路径位于 /root 下 ($INSTALL_DIR)，非 root 用户 '$RUN_USER' 无法访问 /root 目录。" >&2
  echo "        推荐做法：将发布包移动到 /opt/jf-logbook 后再运行安装；" >&2
  echo "        或显式指定 --user root。" >&2
  exit 1
fi

# ==================== 2. 探测 Python 3.10+ ====================
detect_python() {
  if [[ -n "$PYTHON_BIN" ]]; then
    echo "$PYTHON_BIN"
    return
  fi
  for candidate in python3.12 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      if "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
        command -v "$candidate"
        return
      fi
    fi
  done
  return 1
}

if ! PY_EXEC="$(detect_python)"; then
  echo "[ERROR] 未检测到 Python 3.10+，请先安装 Python 3（如 Ubuntu/Debian: apt install python3 python3-venv）。" >&2
  exit 1
fi

PY_VER="$("$PY_EXEC" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
echo "[INFO] 使用 Python: $PY_EXEC ($PY_VER)"

# ==================== 3. 准备系统运行用户 ====================
if [[ "$RUN_USER" == "root" ]]; then
  RUN_GROUP="root"
else
  if ! id "$RUN_USER" >/dev/null 2>&1; then
    NOLOGIN_BIN="/usr/sbin/nologin"
    [[ -x "$NOLOGIN_BIN" ]] || NOLOGIN_BIN="/sbin/nologin"
    [[ -x "$NOLOGIN_BIN" ]] || NOLOGIN_BIN="/bin/false"
    useradd --system --no-create-home --shell "$NOLOGIN_BIN" "$RUN_USER" 2>/dev/null \
      || useradd -r -M -s "$NOLOGIN_BIN" "$RUN_USER"
    echo "[INFO] 已创建专用系统用户: $RUN_USER"
  fi
  RUN_GROUP="$(id -gn "$RUN_USER")"
fi

# ==================== 4. 准备 .env 配置（绝不覆盖已有敏感配置） ====================
ENV_FILE="$INSTALL_DIR/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f "$INSTALL_DIR/.env.example" ]]; then
    cp "$INSTALL_DIR/.env.example" "$ENV_FILE"
  else
    touch "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "[INFO] 已初始化配置文件: $ENV_FILE (权限 600)"
else
  echo "[INFO] 检测到已有配置文件 $ENV_FILE，升级时保留现有设置。"
fi

upsert_env() {
  local key="$1"
  local val="$2"
  if grep -qE "^#?[[:space:]]*${key}=" "$ENV_FILE"; then
    "$PY_EXEC" - "$ENV_FILE" "$key" "$val" <<'PY'
import re, sys
path, key, val = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path, encoding="utf-8").read().splitlines()
out, replaced = [], False
pat = re.compile(rf"^#?\s*{re.escape(key)}=")
for line in lines:
    if not replaced and pat.match(line):
        out.append(f"{key}={val}")
        replaced = True
    else:
        out.append(line)
if not replaced:
    out.append(f"{key}={val}")
open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

read_env() {
  local key="$1"
  local fallback="$2"
  local v
  v="$(grep -E "^${key}=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | tr -d '"\r' || true)"
  if [[ -n "$v" ]]; then
    echo "$v"
  else
    echo "$fallback"
  fi
}

if [[ -n "$BIND_HOST" ]]; then
  upsert_env "JF_HOST" "$BIND_HOST"
fi
if [[ -n "$PORT" ]]; then
  upsert_env "JF_PORT" "$PORT"
fi
if [[ -n "$DATA_DIR" ]]; then
  upsert_env "JF_DATA_DIR" "$DATA_DIR"
fi

FINAL_HOST="$(read_env "JF_HOST" "0.0.0.0")"
FINAL_PORT="$(read_env "JF_PORT" "8080")"
FINAL_DATA_DIR="$(read_env "JF_DATA_DIR" "$INSTALL_DIR/data")"
if [[ "$FINAL_DATA_DIR" != /* ]]; then
  FINAL_DATA_DIR="$INSTALL_DIR/$FINAL_DATA_DIR"
fi
upsert_env "JF_DATA_DIR" "$FINAL_DATA_DIR"
chown "$RUN_USER:$RUN_GROUP" "$ENV_FILE"
chmod 600 "$ENV_FILE"

# ==================== 5. 创建虚拟环境并安装依赖（自动识别离线 wheelhouse） ====================
VENV_DIR="$INSTALL_DIR/.venv"
if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  echo "[INFO] 正在创建 Python 虚拟环境 ($VENV_DIR)..."
  if ! "$PY_EXEC" -m venv "$VENV_DIR"; then
    echo "[ERROR] 创建虚拟环境失败，请确认已安装 python3-venv 包（如 apt install python3-venv）。" >&2
    exit 1
  fi
fi

PIP_BIN="$VENV_DIR/bin/pip"
WHEEL_DIR="$INSTALL_DIR/wheelhouse"
HAS_WHEELS=0
if [[ -d "$WHEEL_DIR" ]] && compgen -G "$WHEEL_DIR/*.whl" >/dev/null 2>&1; then
  HAS_WHEELS=1
fi

if [[ "$HAS_WHEELS" -eq 1 ]]; then
  echo "[INFO] 检测到离线依赖目录 ($WHEEL_DIR)，执行纯离线安装..."
  REQ_FILE="$INSTALL_DIR/requirements.lock"
  [[ -f "$REQ_FILE" ]] || REQ_FILE="$INSTALL_DIR/requirements.txt"
  if ! "$PIP_BIN" install --no-index --find-links="$WHEEL_DIR" -r "$REQ_FILE"; then
    echo "[WARN] 使用 requirements.lock 离线安装失败，尝试使用 requirements.txt 匹配离线包..." >&2
    if ! "$PIP_BIN" install --no-index --find-links="$WHEEL_DIR" -r "$INSTALL_DIR/requirements.txt"; then
      echo "[ERROR] 离线安装失败！常见原因：当前主机 Python ($PY_VER) 与离线包构建时的 Python 次版本不一致。" >&2
      echo "        请下载匹配当前 Python 版本的离线主机包，或使用 Docker 离线包（免疫 Python 版本差异）。" >&2
      exit 1
    fi
  fi
else
  echo "[INFO] 未检测到 wheelhouse/，执行在线依赖安装..."
  PIP_EXTRA=()
  if [[ -n "$PIP_MIRROR" ]]; then
    PIP_EXTRA+=(--index-url "$PIP_MIRROR")
  fi
  if [[ -f "$INSTALL_DIR/requirements.lock" ]]; then
    if ! "$PIP_BIN" install "${PIP_EXTRA[@]}" -r "$INSTALL_DIR/requirements.lock"; then
      echo "[WARN] requirements.lock 与当前 Python ($PY_VER) 存在版本差异，回退至 requirements.txt 安装..." >&2
      "$PIP_BIN" install "${PIP_EXTRA[@]}" -r "$INSTALL_DIR/requirements.txt"
    fi
  else
    "$PIP_BIN" install "${PIP_EXTRA[@]}" -r "$INSTALL_DIR/requirements.txt"
  fi
fi

# ==================== 6. 收紧目录与数据权限 ====================
chmod +x "$INSTALL_DIR/run.sh"
mkdir -p "$FINAL_DATA_DIR/uploads"
chown -R "$RUN_USER:$RUN_GROUP" "$FINAL_DATA_DIR" "$VENV_DIR"
chmod 700 "$FINAL_DATA_DIR" "$FINAL_DATA_DIR/uploads"
shopt -s nullglob
for dbfile in "$FINAL_DATA_DIR"/jf_logbook.db*; do
  chmod 600 "$dbfile"
done
shopt -u nullglob

# ==================== 7. 渲染并注册 systemd 服务 ====================
if ! command -v systemctl >/dev/null 2>&1; then
  echo "[WARN] 当前系统未检测到 systemctl，已完成依赖与目录配置，可手动执行 ./run.sh 启动。"
  exit 0
fi

"$PY_EXEC" - "$INSTALL_DIR/deploy/jf-logbook.service.tpl" "$UNIT_FILE" \
  "$INSTALL_DIR" "$RUN_USER" "$RUN_GROUP" "$FINAL_DATA_DIR" "$FINAL_HOST" "$FINAL_PORT" <<'PY'
import sys
tpl_path, out_path, install_dir, user, group, data_dir, host, port = sys.argv[1:9]
content = open(tpl_path, encoding="utf-8").read()
repl = {
    "{{INSTALL_DIR}}": install_dir,
    "{{RUN_USER}}": user,
    "{{RUN_GROUP}}": group,
    "{{DATA_DIR}}": data_dir,
    "{{HOST}}": host,
    "{{PORT}}": port,
}
for k, v in repl.items():
    content = content.replace(k, v)
open(out_path, "w", encoding="utf-8").write(content)
PY
chmod 644 "$UNIT_FILE"
echo "[INFO] 已生成 systemd 服务单元: $UNIT_FILE"

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}.service"

if [[ "$NO_START" -eq 1 ]]; then
  echo "[OK] 安装完成（已按 --no-start 跳过启动）。后续可执行：systemctl start ${SERVICE_NAME}.service"
  exit 0
fi

systemctl restart "${SERVICE_NAME}.service"

# ==================== 8. 健康探活 ====================
PROBE_HOST="127.0.0.1"
if [[ "$FINAL_HOST" != "0.0.0.0" && "$FINAL_HOST" != "127.0.0.1" && -n "$FINAL_HOST" ]]; then
  PROBE_HOST="$FINAL_HOST"
fi
HEALTH_URL="http://${PROBE_HOST}:${FINAL_PORT}/api/health"
echo "[INFO] 等待服务就绪 ($HEALTH_URL)..."

READY=0
for _ in $(seq 1 20); do
  if "$VENV_DIR/bin/python" -c "import urllib.request; urllib.request.urlopen('$HEALTH_URL', timeout=2).read()" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [[ "$READY" -eq 1 ]]; then
  echo "[OK] 机房巡检手账安装并启动成功！"
  echo "     服务名:   ${SERVICE_NAME}.service (运行用户: ${RUN_USER})"
  echo "     数据目录: ${FINAL_DATA_DIR}"
  echo "     访问地址: http://<本机IP>:${FINAL_PORT}"
  echo "     查看日志: journalctl -u ${SERVICE_NAME}.service -f"
else
  echo "[ERROR] 20 秒内健康探活未通过，请排查服务日志：" >&2
  journalctl -u "${SERVICE_NAME}.service" -n 30 --no-pager >&2 || true
  exit 1
fi

