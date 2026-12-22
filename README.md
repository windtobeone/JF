# 机房巡检手账（JF Inspection Logbook）

面向机房运维团队的**移动端优先在线巡检手账系统**，严格遵循 **Web Admin HIG** 设计规范。支持手机现场拍照（自动压缩 + 可选时间签名水印）、多机房下拉选择与隔离统计、随日期演进的手账卡片与月度打卡日历、异常闭环跟踪、温湿度与电表趋势图、单篇及整月 A4 纸质《机房日志》打印归档、月度 CSV 导出与账号权限保护。

---

## 核心特性（v1.3.0）

- **企业级安全与防误操作加固**：全站 HTTP 安全响应头（CSP / `nosniff` / `DENY`）、同源 CSRF 校验、有界双桶防爆破限流、Pillow 防解压炸弹与线程池异步传图、CSV 防公式注入、默认关闭生产 OpenAPI 公开页、宿主机 `0700/0600` 权限与容器只读/systemd 沙箱。
- **多机房位置下拉与后台管理**：管理员可在「机房管理」随时新增、改名、排序或停用多个机房（默认初始化「默认机房」）；值班员在手机端下拉快速选择机房并自动记忆上次选择，联动对应机房的同日防重提示、上次抄表读数参考、打卡日历、趋势图与照片水印。
- **完整还原《机房日志》表单**：覆盖抬头（机房位置/日期/自动星期/天气/室外温度/班次）、五大检查模块（16 项状态 + 温湿度/电压/电流/电表抄表 + 每行独立备注）、重要事件记载与值班人员签名；新建时自动显示**上次抄表读数参考**。
- **月度打卡日历 & 温湿度/电表趋势图**：日历一眼区分正常、待闭环异常、已闭环、今日未检与漏检日期（点漏检日可一键补录）；趋势图展示机房温湿度曲线与分机房电表日增量。
- **手机端拍照、水印与分张进度上传**：支持「现场拍照（后置摄像头）」与「相册多选」，Canvas 自动压缩并可选叠加「日期时间 · 机房 · 值班人」水印；保存时逐张上传显示实时进度，弱网失败支持单张重试。
- **单篇 & 整月批量标准 A4 PDF 导出与打印**：后端内置纯 Python A4 PDF 引擎与开源中文字体（零系统库依赖），支持手机（含夸克/微信/Safari）及电脑一键导出标准 A4 装订 PDF（含完整表格、异常高亮、闭环说明与现场照片），电脑端同时支持浏览器直打。
- **双模式零源码交付（Docker + 主机部署）**：目标主机无需 `git clone`，GitHub Actions 自动构建 `linux/amd64` Docker 镜像与纯离线/在线发布包，同时提供可选 Nginx HTTPS 反向代理模板。

---

## 快速部署指南（目标主机均无需 `git clone`）

> 完整选型流程、操作检查清单与常见排障请查阅：[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

前往本仓库 **GitHub Releases** 页面下载对应发布包（或直接拉取 GHCR 镜像），支持以下 4 种场景：

### 场景 A：Docker 纯离线部署（推荐，免疫宿主机系统与 Python 差异）

1. 从 Release 下载 `jf-logbook-docker-offline-amd64-<版本>.tar.gz` 并拷贝至目标 x86_64 Linux 主机。
2. 解压并一键导入镜像启动：
   ```bash
   tar -xzf jf-logbook-docker-offline-amd64-v1.3.0.tar.gz
   cd jf-logbook-docker-v1.3.0
   bash deploy-docker.sh
   ```
   脚本会自动完成 `docker load`、按 `.env.example` 初始化 `.env`、`docker compose up -d` 及 `/api/health` 探活。

> 如纯离线环境同时需要容器化 Nginx HTTPS 反代，再下载 `jf-logbook-docker-nginx-offline-amd64-<版本>.tar.gz` 解压到同一目录，放入证书后运行 `bash deploy-docker.sh --with-nginx`。

### 场景 B：Docker 在线镜像部署（目标主机可连 GHCR / 私有镜像仓）

无需源码，仅需将 `docker-compose.yml` 与 `.env.example` 拷贝至目标主机（若仓库为 Private，首次需执行一次 `docker login ghcr.io`）：

```bash
cp .env.example .env
# 在 .env 中确认 JF_IMAGE=ghcr.io/windtobeone/jf:latest（可按需修改端口/密码）
docker compose pull
docker compose up -d
```

### 场景 C：主机纯离线部署（无 Docker、纯内网 x86_64 Linux）

1. 从 Release 下载匹配目标机 Python 版本的离线包（如 `jf-logbook-host-offline-py312-amd64-<版本>.tar.gz` 或 `py311` 版），拷贝至目标主机。
2. 解压并一键安装 `systemd` 常驻服务：
   ```bash
   tar -xzf jf-logbook-host-offline-py312-amd64-v1.3.0.tar.gz
   cd jf-logbook-host-v1.3.0
   sudo bash deploy/install-host.sh
   ```
   脚本检测到包内 `wheelhouse/` 会自动走 `pip --no-index` 纯离线安装，并自动创建专用低权用户 `jf`、配置 `systemd` 沙箱服务、开机自启与健康探活。

### 场景 D：主机在线部署（无 Git，但可连公网或内网 PyPI）

1. 从 Release 下载轻量包 `jf-logbook-host-online-<版本>.tar.gz`（约 200KB，兼容 Python 3.10~3.13）。
2. 解压并一键安装（可选 `--pip-mirror` 指定国内/内网镜像源）：
   ```bash
   tar -xzf jf-logbook-host-online-v1.3.0.tar.gz
   cd jf-logbook-host-v1.3.0
   sudo bash deploy/install-host.sh --pip-mirror https://pypi.tuna.tsinghua.edu.cn/simple
   ```

`install-host.sh` 常用参数：
- `--port 9000`：自定义监听端口（默认 `8080`）
- `--bind 127.0.0.1`：前挂本机 Nginx 时仅监听回环地址
- `--user jf` / `--user root`：指定运行用户（默认自动创建无登录用户 `jf`）
- `--data-dir /var/lib/jf-logbook`：自定义数据与照片目录（便于跨目录升级）
- `--uninstall`：停服并移除 `systemd` 服务（**默认保留 `data/` 与 `.env` 不删数据**）

---

## 可选 Nginx HTTPS 反向代理

仓库提供两份开箱即用的 Nginx 模板（已配置 `client_max_body_size 15m` 适配 10MB 照片上传、透传 `Host $http_host` 保障同源 CSRF 校验、透传真实客户端 IP 保障登录限流）：

1. **宿主机 Nginx（配合主机部署或 Docker 映射 `127.0.0.1:8080`）**：
   - 复制 [deploy/nginx/jf-logbook.conf](deploy/nginx/jf-logbook.conf) 到 `/etc/nginx/conf.d/jf-logbook.conf`，修改域名与证书路径后 `nginx -t && systemctl reload nginx`。
   - 在 `.env` 中设置：
     ```env
     JF_HOST=127.0.0.1
     JF_BIND_IP=127.0.0.1
     JF_COOKIE_SECURE=1
     JF_PROXY_HEADERS=1
     JF_FORWARDED_ALLOW_IPS=127.0.0.1
     ```
2. **Docker Compose 内置 Nginx Profile**：
   - 将证书放入 `deploy/nginx/certs/fullchain.pem` 与 `deploy/nginx/certs/privkey.pem`；
   - 在 `.env` 中设置 `JF_COOKIE_SECURE=1`、`JF_PROXY_HEADERS=1`、`JF_FORWARDED_ALLOW_IPS=172.16.0.0/12,10.0.0.0/8,192.168.0.0/16,127.0.0.1`；
   - 运行 `bash deploy-docker.sh --with-nginx`（或 `docker compose --profile nginx up -d`）。

> 若内网仅使用纯 HTTP（无 TLS 证书），保持 `JF_COOKIE_SECURE=0` 即可，Nginx 模板内已附带纯 HTTP 80 端口反代注释块。

---

## 初始管理员账号与常用环境变量

首次启动数据库为空时自动初始化：
- **账号**：`admin`
- **默认密码**：`Admin@123456`（登录后系统将顶部横幅提示及时修改，也可在首次启动前通过 `.env` 中 `JF_ADMIN_PASSWORD` 指定）

完整环境变量见 [.env.example](.env.example)：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `TZ` | `Asia/Shanghai` | 运行时区（务必保持与巡检所在地一致） |
| `JF_HOST` / `JF_BIND_IP` | `0.0.0.0` | 主机监听地址 / Docker 映射地址 |
| `JF_PORT` | `8080` | 监听端口 |
| `JF_DATA_DIR` | `./data` | SQLite 数据库与上传照片持久化目录 |
| `JF_ADMIN_PASSWORD` | `Admin@123456` | 首次初始化管理员密码 |
| `JF_COOKIE_SECURE` | `0` | 部署于 HTTPS 反代后设为 `1` |
| `JF_PROXY_HEADERS` | `0` | 位于 Nginx 等反代后设为 `1` |
| `JF_FORWARDED_ALLOW_IPS` | `127.0.0.1` | 受信反代 IP/网段 |
| `JF_ENABLE_DOCS` | `0` | 设为 `1` 时启用 `/docs`、`/redoc`、`/openapi.json`（生产默认关闭） |

---

## 升级、双模式互迁与备份

- **平滑升级**：
  - Docker：导入新版镜像（或 `docker compose pull`）→ `docker compose up -d`，自动保留 `./data` 并完成 SQLite 幂等迁移。
  - 主机：解压新版发布包后重跑 `sudo bash deploy/install-host.sh`（如自定义了数据目录请传相同 `--data-dir`），脚本自动保留既有 `.env` 与 `data/`。
- **主机 ↔ Docker 互迁**：先停止原服务确保 SQLite WAL 落盘，再将原 `data/` 目录完整复制到目标模式的 `data/` 路径后启动即可（同一份 `data/` 严禁双开）。
- **数据热备**：全部持久化数据位于 `data/` 目录（`data/jf_logbook.db` 与 `data/uploads/`），建议使用：
  ```bash
  sqlite3 data/jf_logbook.db ".backup 'jf_logbook_$(date +%F).db'"
  tar -czf jf_uploads_$(date +%F).tar.gz data/uploads/
  ```

---

## 发版打包与开发验证

- **GitHub Actions 自动出包**：推送 `v*` 标签（如 `git tag v1.3.0 && git push origin v1.3.0`）或在 GitHub Actions 页面手动触发 `Release` 工作流，自动完成 `pytest` 门禁、GHCR 镜像构建与全部离线/在线压缩包发布。
- **本地手动打主机发布包（无需 Docker）**：
  ```bash
  bash deploy/build-release.sh --host-online --version v1.3.0
  bash deploy/build-release.sh --host-offline --py-version 3.12 --version v1.3.0
  ```
- **生产部署与运维手册**：[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- **架构与 API 契约文档**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **自动化接口测试**：`.venv/bin/pytest -v`
- **Web Admin HIG 静态合规校验**：`python3 /root/.gemini/config/plugins/web-admin-hig/scripts/verify_hig.py --target frontend`
