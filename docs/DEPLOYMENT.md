# 机房巡检手账（JF Inspection Logbook）生产部署与运维手册

> 适用版本：`v1.3.0` | 目标架构：`x86_64 (linux/amd64)` | 特性：目标主机**全程无需 `git clone`**，在线与纯离线内网全覆盖。

---

## 1. 部署方式选型指南

```mermaid
flowchart TD
    Start["目标服务器部署选型"] --> HasDocker{"目标机是否已装 Docker？"}
    HasDocker -- "是（最推荐，免疫 Python/系统差异）" --> DockerNet{"目标机能否访问 ghcr.io？"}
    DockerNet -- "不能（纯离线内网）" --> A["场景 A：Docker 纯离线包\njf-logbook-docker-offline-amd64-vX.Y.Z.tar.gz"]
    DockerNet -- "能（联网/私有镜像仓）" --> B["场景 B：Docker 在线拉镜像\nghcr.io/windtobeone/jf:latest"]
    HasDocker -- "否（裸机/VM systemd）" --> HostNet{"目标机能否访问 PyPI / 内网镜像源？"}
    HostNet -- "不能（纯离线内网）" --> C["场景 C：主机纯离线包（内置 wheelhouse）\njf-logbook-host-offline-py312/py311-amd64-vX.Y.Z.tar.gz"]
    HostNet -- "能（可连 PyPI / 清华源）" --> D["场景 D：主机轻量在线包（87KB，Py 3.10~3.13）\njf-logbook-host-online-vX.Y.Z.tar.gz"]
```

| 场景 | 目标机前置要求 | 优势 | 推荐指数 |
| --- | --- | --- | --- |
| **A. Docker 纯离线包** | Docker + Compose（无需外网） | 免疫宿主机操作系统与 Python 版本差异，1 条命令上线 | ★★★★★ |
| **B. Docker 在线拉镜像** | Docker + Compose + 可访问 GHCR | 无需传大文件，升级仅 `pull && up -d` | ★★★★☆ |
| **C. 主机纯离线包** | Linux `systemd` + Python 3.12 或 3.11 + `venv` | 无 Docker 依赖，安装包仅 ~19 MB，纯离线安装 | ★★★★☆ |
| **D. 主机轻量在线包** | Linux `systemd` + Python 3.10~3.13 + `venv` + PyPI | 压缩包仅 ~87 KB，跨主流 Linux 发行版通用 | ★★★☆☆ |

---

## 2. 第一步：在 GitHub 手动触发出包并获取交付产物

1. 打开仓库 **Actions** 页面 → 左侧选择 **Release Artifacts (Docker + Host Bundles)** → 点击右侧 **Run workflow**。
2. 参数填写：
   - **Use workflow from**：`Branch: master`
   - **version**：留空（自动读取 `backend/config.py` 生成 `v1.3.0`），或手动输入版本号（如 `v1.3.0`）
   - **publish_release**：勾选 `true`（同时推送 GHCR 镜像并发布到 GitHub Releases；如仅做演练测试可取消勾选，产物可在本次 Run 页面底部的 Artifacts 下载）
3. 等待 `test`（单测与脚本语法门禁）和 `release`（Docker 构建 + 真实容器安全冒烟 + 打包上传）两个 Job 全部变绿（约 2~3 分钟）。
4. 进入仓库 **Releases** 页面，按需下载对应文件与 `SHA256SUMS.txt`：
   - `jf-logbook-docker-offline-amd64-v1.3.0.tar.gz`（Docker 纯离线完整包）
   - `jf-logbook-docker-nginx-offline-amd64-v1.3.0.tar.gz`（可选：纯离线 Nginx 容器镜像附加包）
   - `jf-logbook-host-offline-py312-amd64-v1.3.0.tar.gz`（主机纯离线包，Python 3.12）
   - `jf-logbook-host-offline-py311-amd64-v1.3.0.tar.gz`（主机纯离线包，Python 3.11）
   - `jf-logbook-host-online-v1.3.0.tar.gz`（主机轻量在线包，Python 3.10~3.13）

> [!TIP]
> 拷贝到目标机后，建议先用 `sha256sum -c --ignore-missing SHA256SUMS.txt` 校验压缩包完整性，避免内网传输截断。

---

## 3. Docker 部署操作步骤

### 3.1 场景 A：Docker 纯离线部署（最推荐）

将 `jf-logbook-docker-offline-amd64-v1.3.0.tar.gz` 拷贝至目标机（建议放 `/opt/` 下）：

```bash
cd /opt
tar -xzf jf-logbook-docker-offline-amd64-v1.3.0.tar.gz
cd jf-logbook-docker-v1.3.0

# 可选：首次启动前自定义端口或初始管理员密码（不手动复制时脚本也会自动生成 .env）
cp .env.example .env && chmod 600 .env
# vi .env

# 一键导入离线镜像、启动容器并做 /api/health 探活
bash deploy-docker.sh
```

脚本执行完毕看到 `[OK] 机房巡检手账已启动并通过健康检查！` 即部署完成，浏览器访问 `http://<服务器IP>:8080`。

> [!NOTE]
> 离线包内的 `.env.example` 已自动将 `JF_IMAGE` 预设为 `jf-logbook:v1.3.0`（与导入的本地镜像标签完全一致），无需手工修改镜像名。

### 3.2 场景 B：Docker 在线拉镜像部署

目标机只需放置 `docker-compose.yml` 与 `.env.example`（如需容器内置 Nginx 再一并复制 `deploy/nginx/`）：

```bash
mkdir -p /opt/jf-logbook && cd /opt/jf-logbook
# 拷贝 docker-compose.yml 与 .env.example 到此目录

# 若 GitHub 仓库为私有库，首次拉取需先登录 GHCR（使用含 read:packages 权限的 PAT）
docker login ghcr.io -u windtobeone

cp .env.example .env && chmod 600 .env
# 确认 .env 中 JF_IMAGE=ghcr.io/windtobeone/jf:latest（或指定 :v1.3.0）

docker compose pull
docker compose up -d
```

### 3.3 Docker 日常运维命令

```bash
# 查看容器运行状态与最近日志
bash deploy-docker.sh --status
# 或直接用 docker compose
docker compose ps
docker compose logs -f jf-logbook

# 停止服务（安全保留 ./data 数据与 .env 配置）
bash deploy-docker.sh --down

# 修改 .env 后重启生效
docker compose up -d
```

---

## 4. 主机部署操作步骤（无 Docker，Linux `systemd`）

> [!IMPORTANT]
> **路径注意**：脚本默认创建非 `root` 专用系统用户 `jf` 来运行服务。请将发布包解压/复制到 **`/opt/jf-logbook`**（或其他非 `/root` 目录），不要留在 `/root` 下（`/root` 默认 `700` 权限，非 `root` 用户无法进入）；如必须放在 `/root` 下，请显式传入 `--user root`。

### 4.1 场景 C：主机纯离线部署（内置 `wheelhouse/`）

1. 先在目标主机确认 Python 版本与 `venv` 模块可用：
   ```bash
   python3 --version          # 例如 Python 3.12.3 → 选 py312 包；Python 3.11.x → 选 py311 包
   python3 -m venv --help >/dev/null && echo "venv OK"
   ```
2. 解压并一键安装启动：
   ```bash
   tar -xzf jf-logbook-host-offline-py312-amd64-v1.3.0.tar.gz
   sudo mkdir -p /opt/jf-logbook
   sudo cp -a jf-logbook-host-py312-v1.3.0/. /opt/jf-logbook/
   cd /opt/jf-logbook

   sudo bash deploy/install-host.sh
   ```
   脚本检测到 `wheelhouse/` 目录后会自动执行 `pip install --no-index` 纯离线安装、自动收紧 `data/` 为 `0700`、注册并启动 `jf-logbook.service` 及健康探活。

### 4.2 场景 D：主机在线部署（无 Git，可连 PyPI / 镜像源）

```bash
tar -xzf jf-logbook-host-online-v1.3.0.tar.gz
sudo mkdir -p /opt/jf-logbook
sudo cp -a jf-logbook-host-v1.3.0/. /opt/jf-logbook/
cd /opt/jf-logbook

# 国内网络建议加 --pip-mirror 加速
sudo bash deploy/install-host.sh --pip-mirror https://pypi.tuna.tsinghua.edu.cn/simple
```

### 4.3 `install-host.sh` 常用参数与主机运维命令

| 参数 | 默认值 | 用途 |
| --- | --- | --- |
| `--port <端口>` | `8080` | 自定义监听端口 |
| `--bind <地址>` | `0.0.0.0` | 前挂本机 Nginx 时建议改为 `127.0.0.1` |
| `--user <用户>` | `jf` | 运行用户（自动创建无登录用户 `jf`；也可传 `root`） |
| `--data-dir <目录>` | `<安装目录>/data` | 独立数据目录（推荐 `/var/lib/jf-logbook`，升级更清爽） |
| `--pip-mirror <URL>` | 无 | 在线模式指定 PyPI 镜像源 |
| `--uninstall` | — | 停止并移除 `systemd` 服务（**保留 `data/` 与 `.env` 不删数据**） |

日常维护命令：
```bash
systemctl status jf-logbook          # 查看服务状态
systemctl restart jf-logbook         # 修改 .env 后重启生效
journalctl -u jf-logbook -f          # 实时查看日志
```

---

## 5. 可选：启用 Nginx HTTPS（或内网 HTTP）反向代理

### 5.1 准备 TLS 证书

- 若有正式域名证书，直接准备 `fullchain.pem` 与 `privkey.pem`。
- 若纯内网需自签名 HTTPS 证书（例如手机浏览器测试），可用以下命令快速生成：
  ```bash
  openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout privkey.pem -out fullchain.pem -subj "/CN=jf-logbook.local"
  chmod 600 privkey.pem
  ```

### 5.2 方式一：Docker Compose 内置 Nginx Profile

1. （纯离线环境）在 `jf-logbook-docker-v1.3.0/` 目录内解压附加包（自动释放至 `image/nginx-1.27-alpine-amd64.tar.gz`）：
   ```bash
   tar -xzf ../jf-logbook-docker-nginx-offline-amd64-v1.3.0.tar.gz
   ```
2. 将 `fullchain.pem` 与 `privkey.pem` 放入 `deploy/nginx/certs/`。
3. 编辑 `.env`（**必须同步开启安全 Cookie 与反代头**）：
   ```env
   JF_BIND_IP=127.0.0.1
   JF_COOKIE_SECURE=1
   JF_PROXY_HEADERS=1
   JF_FORWARDED_ALLOW_IPS=172.16.0.0/12,10.0.0.0/8,192.168.0.0/16,127.0.0.1
   ```
4. 启动：
   ```bash
   bash deploy-docker.sh --with-nginx
   ```

### 5.3 方式二：宿主机已装 Nginx（配合主机部署或 Docker）

1. 复制模板到 Nginx 配置目录并修改 `server_name` 及证书路径：
   ```bash
   sudo cp deploy/nginx/jf-logbook.conf /etc/nginx/conf.d/jf-logbook.conf
   sudo vi /etc/nginx/conf.d/jf-logbook.conf
   ```
   > 若内网仅走纯 HTTP 80 端口（无证书），请注释模板中的 80 跳转块与 443 块，取消文件末尾「纯内网 HTTP 80 反代示例」注释，并将 `.env` 中 `JF_COOKIE_SECURE` 保持为 `0`。
2. 编辑项目 `.env` 并重启应用：
   ```env
   JF_HOST=127.0.0.1
   JF_BIND_IP=127.0.0.1
   JF_COOKIE_SECURE=1
   JF_PROXY_HEADERS=1
   JF_FORWARDED_ALLOW_IPS=127.0.0.1
   ```
   - 主机部署：`sudo systemctl restart jf-logbook`
   - Docker 部署：`docker compose up -d`
3. 校验并重载 Nginx：
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

---

## 6. 首次上线检查清单（必做）

1. **防火墙放行**：
   - 未挂 Nginx：放行 `8080/tcp`（Ubuntu `sudo ufw allow 8080/tcp`；CentOS/Rocky `sudo firewall-cmd --permanent --add-port=8080/tcp && sudo firewall-cmd --reload`）。
   - 已挂 Nginx：仅放行 `80/tcp` 与 `443/tcp`，无需对外暴露 `8080`。
2. **安全探针自检**：
   ```bash
   curl -fsS http://127.0.0.1:8080/api/health          # 预期: {"status":"ok","version":"1.3.0"}
   curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/docs      # 预期: 404
   curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/api/logs  # 预期: 401
   ```
3. **首次登录修改默认密码**：
   - 默认账号：`admin` / 默认密码：`Admin@123456`（或你在 `.env` 中设置的 `JF_ADMIN_PASSWORD`）。
   - 登录后请立即通过右上角**修改密码**更换为强密码，再进入「机房管理」配置真实机房列表，进入「人员管理」为值班员创建独立账号。

---

## 7. 平滑升级、双模式互迁与数据热备

### 7.1 版本平滑升级（保留数据与配置）

- **Docker 升级**：
  - 在线：修改 `.env` 中的 `JF_IMAGE` 标签（或用 `:latest`）→ `docker compose pull && docker compose up -d`
  - 离线：解压新版包，将新版 `image/*.tar.gz`、`docker-compose.yml`、`deploy-docker.sh` 覆盖到原部署目录（**切勿删除原 `.env` 与 `data/`**），更新 `.env` 中的 `JF_IMAGE` 为新版本号 → 运行 `bash deploy-docker.sh`
- **主机升级**：
  - 解压新版发布包覆盖 `/opt/jf-logbook` 代码文件（**切勿覆盖 `.env` 与 `data/`**），重新执行 `sudo bash deploy/install-host.sh`（若使用了自定义 `--data-dir` 请传入相同路径）即可自动平滑迁移数据库并重启。

### 7.2 主机 ↔ Docker 无缝互迁

两种模式的数据目录结构（`data/jf_logbook.db` + `data/uploads/`）100% 兼容：

> [!CAUTION]
> **单活铁律**：同一份 `data/jf_logbook.db` 同一时间绝对禁止由主机进程和 Docker 容器同时读写！

1. **停止旧服务**（确保 SQLite WAL 落盘合并）：
   - 主机停服：`sudo systemctl stop jf-logbook`
   - 或 Docker 停服：`bash deploy-docker.sh --down`
2. **完整拷贝 `data/` 目录**到目标模式的 `data/` 路径。
3. **启动新服务**：
   - 迁往 Docker：`bash deploy-docker.sh`（entrypoint 会自动修正 `./data` 属主为容器内 `jf:jf` 并保持 `0700/0600`）
   - 迁往主机：`sudo bash deploy/install-host.sh`（安装脚本会自动修正 `data/` 属主与权限）

### 7.3 SQLite 热备与定时备份（推荐接入 `crontab`）

不要在服务运行时直接 `cp jf_logbook.db`（WAL 写入瞬间可能损坏备份），请使用 `sqlite3 .backup`：

```bash
#!/usr/bin/env bash
set -euo pipefail
DATA_DIR="/opt/jf-logbook/data"        # Docker 模式改为对应 ./data 绝对路径
BACKUP_DIR="/var/backups/jf-logbook"
DAY="$(date +%F)"

mkdir -p "$BACKUP_DIR"
sqlite3 "$DATA_DIR/jf_logbook.db" ".backup '$BACKUP_DIR/jf_logbook_${DAY}.db'"
tar -czf "$BACKUP_DIR/jf_uploads_${DAY}.tar.gz" -C "$DATA_DIR" uploads
# 保留最近 30 天备份
find "$BACKUP_DIR" -type f -mtime +30 -delete
```

---

## 8. 常见问题速查（Troubleshooting）

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| 上传现场照片报 `413` | 前置 Nginx 默认限制请求体 `1MB` | 在 Nginx 配置增加 `client_max_body_size 15m;` 并 reload |
| 挂反代后保存日志报 `403 CSRF 防护` | 反代未透传原始 `Host`（含端口） | 在 Nginx 配置 `proxy_set_header Host $http_host;` |
| 登录成功后刷新又跳回登录页 | 纯 HTTP 环境下误开启了 `JF_COOKIE_SECURE=1` | 改为 `JF_COOKIE_SECURE=0` 重启（仅 HTTPS 环境设 `1`） |
| 挂反代后某人输错密码连累其他人被限流 | Uvicorn 未解析反代头，全员共用反代 IP | `.env` 设 `JF_PROXY_HEADERS=1` 并配对 `JF_FORWARDED_ALLOW_IPS`，Nginx 传 `X-Forwarded-For` |
| 凌晨 00:00~08:00 打卡日历“今日未检/漏检”差一天 | 系统或容器时区为 UTC | 确认 `.env` 中 `TZ=Asia/Shanghai` 并重启服务 |
| 主机安装报错“部署路径位于 `/root` 下” | 非 `root` 用户 `jf` 无权限遍历 `/root` | 将目录移至 `/opt/jf-logbook` 后重跑，或显式传 `--user root` |
| 离线主机安装报找不到 wheel | 目标机 Python 次版本与离线包不匹配 | 检查 `python3 --version` 换对应 `py312`/`py311` 包，或改用 Docker 离线包 |
