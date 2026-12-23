# 机房巡检手账（JF Inspection Logbook）架构与 API 契约文档

> 版本：v1.3.0（安全加固 + 代码卫生 + 模块化架构版）  
> 状态：定稿（与前后端代码 100% 同步）  
> 设计规范：Web Admin HIG（Apple Minimal High-Translucency / Sky Blue `#2B7DE9` / 36px Comfortable / Mobile-First 响应式）

---

## 1. 系统目标与核心业务规则

构建一套面向机房运维团队的**在线机房巡检手账系统**，兼顾**手机端机房现场拍照填报**与**桌面端查阅/趋势分析/A4 纸质表打印归档**：

1. **100% 还原纸质《机房日志》表单（支持多机房位置）**
   - 抬头：**机房位置（下拉选择）**、巡检日期（自动推算星期）、巡检时间、班次标签、天气、室外温度、值班人员签名。
   - 多机房维护：仅管理员（`admin`）可在「机房管理」中新增、改名、排序、启用/停用或删除空机房；系统首次初始化自动预置 1 个「默认机房」，存量历史日志幂等迁移自动归属该机房；已有日志的机房禁止物理删除（仅可停用），保障历史台账完整。
   - 五大检查模块（共 16 项状态判定 + 2 组环境/电力抄表 + 每行独立备注）：
     1. **机房环境**：机房温度/湿度、机房清洁情况（干净/不干净）、重要报警信息（无/有）、供电电压/供电电流/电表值。
     2. **保障设备运行情况**：空调、UPS、消防系统、配电箱、监控系统（均为 正常/不正常）。
     3. **服务器运行情况**：设备运行状态、设备清洁、设备告警信息。
     4. **存储设备运行情况**：设备运行状态、设备清洁、设备告警信息。
     5. **网络与安全系统运行情况**：设备运行状态、设备清洁、设备告警信息。
   - 底部：重要事件记载、现场照片画廊（1~12 张，每张可选填说明）。
2. **一日记录策略（按日期 + 机房判定）与月度打卡日历**
   - 数据库允许同一日期存在多条记录（按 `inspection_date DESC, inspection_time DESC, id DESC` 排序），不同机房同日巡检互不冲突。
   - 主页内置可折叠**月度打卡日历**（🟢 正常 / 🔴 待闭环异常 / 🟡 已闭环异常 / 🔵 今日未检 / ⚪ 过去漏检），联动当前机房筛选：仅严格早于今日（`< 今天`）且无记录的日期判定为「漏检」并计入漏检统计；今日未打卡标为「未检」（不计入漏检）。点击有记录日期时，**单条直达该日志详情**、**同日多条自动切换单日筛选**；点击漏检/未检日期则在日历底部**固定高度预占位状态栏**中原地切换补录动作条（彻底零布局抖动，并自动清除旧日期筛选避免状态冲突）。
   - 新建巡检时记住用户上次所选机房，切换机房下拉即时联动：① 按 `日期 + 机房` 实时校验同日已有记录；② 按所选机房拉取**上次抄表读数**（机房温湿度、电压、电流、电表值）作为 `.hig-field-msg` 内联参考提示，避免跨机房误抄。
3. **异常项引导备注与运维闭环跟踪**
   - 表单中任一检查项被选为异常（不正常/不干净/有）时，自动高亮提示填写该行备注并聚焦空备注框，避免交接班缺失故障细节。
   - 含异常项的日志自动进入 `pending`（待闭环）状态；运维团队任意已登录人员可在详情页补充处理说明并标记为 `resolved`（已闭环），或重新打开为 `pending`，完整留痕处理人与处理时间。
4. **手机端现场拍照、可选水印与分张进度上传**
   - 原生 `<input type="file" accept="image/*">` 双入口：「现场拍照（后置摄像头）」与「相册多选」，内网 HTTP 下 100% 可用。
   - 前端上传前使用 Canvas 自动缩放压缩（长边上限 `1920px`，JPEG 质量 `0.82`），并支持开关**「照片自动叠加时间与签名水印」**（默认开启，右下角叠加 `日期时间 · 机房名称 · 值班人`）。
   - 保存日志时采用**逐张上传 + 实时进度反馈**（如 `正在上传照片 2 / 5`），若某张因弱网失败，已成功照片保留入库，失败照片留在队列可直接重试。
   - 服务端使用 Pillow 校验真实图片格式、校正 EXIF 旋转方向、生成 `480px` 缩略图与原图归档存储。
5. **Hash 路由、温湿度/电表趋势图与整月批量 A4 打印**
   - 前端接入标准 Hash 路由（`#journal` / `#log/:id` / `#create` / `#create/:date` / `#edit/:id` / `#rooms` / `#users` / `#print`），完美兼容手机左滑返回键、页面刷新保持定位与日志直链分享。
   - 主页提供可折叠**月度温湿度 & 用电量趋势图**（纯 SVG + `--hig-*` 令牌，零第三方图表依赖），联动机房筛选并按机房独立计算电表增量（避免跨机房电表相减失真）。
   - 支持单篇 A4 纸质还原打印与**整月批量 A4 打印装订版**（按日期正序排列，每篇日志自动分页 `page-break-after: always`）。
6. **账号鉴权、纵深安全防护与常驻守护（v1.3.0 加固）**
   - 关闭公开注册，仅管理员可在「人员管理」中新增/停用账号与重置密码；服务端 SQLite Session + `HttpOnly; SameSite=Lax` Cookie（7 天 / 30 天）；图片接口全链路鉴权。
   - **历史记录防篡改权限策略（策略 B）**：管理员（`admin`）可编辑或删除任意日期、任意人员的巡检日志及照片；普通值班员（`inspector`）仅可编辑或删除**本人当天提交（`created_at` 本地自然日 == 今日）**的日志及照片，跨日后自动锁定为只读（`PUT`/`DELETE` 日志及照片增删改均返回 `403`）；异常闭环处理（`POST /api/logs/{id}/resolve`）支持跨天交接操作并独立留痕处理人。
   - 登录防爆破采用**有界容量双桶滑动窗口限流**（`ip:username` 10 次/5 分钟 + `ip` 全局 30 次/5 分钟，自动淘汰过期键防内存泄漏），并对不存在账号执行等耗时 PBKDF2 虚拟校验防止账号枚举计时侧信道。
   - **Cookie 写接口 CSRF 纵深防护**：对所有状态变更 API（`POST`/`PUT`/`PATCH`/`DELETE`）校验同源 `Origin`/`Referer` 或自定义头 `X-Requested-With: fetch`。
   - **上传与导出安全**：照片上传流式截断单文件上限（≤ 10MB）、Pillow 像素上限防解压炸弹（`25M` 像素）、线程池异步卸载防阻塞事件循环、事务内二次校验防并发突破 12 张上限；CSV 导出自动中和 `= / + / @ / \t / \r` 及非负数 `-` 公式注入；全接口强制校验真实日历日与合法 `YYYY-MM` 月份。
   - **生产 HTTP 安全头与静态防陈旧**：全局注入 `CSP`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: same-origin`；默认关闭 `/docs` `/redoc` `/openapi.json`（仅 `JF_ENABLE_DOCS=1` 开启）；仅挂载运行时必需的 HIG CSS，不暴露 `tokens.json`；`GET /` 强制 `Cache-Control: no-cache, no-store, must-revalidate`，`/static/js/` 原生 ES 模块统一采用 `Cache-Control: no-cache, must-revalidate` + `ETag` 304 协商缓存以杜绝升级后新旧模块混用。
   - **宿主机与服务加固**：`data/` 目录 `0700`、SQLite 主库 `0600`；`deploy/jf-logbook.service` 启用 `UMask=0077`、`NoNewPrivileges=true`、`PrivateTmp=true` 沙箱隔离。

---

## 2. 技术栈与目录结构

- **后端**：Python 3.12 + FastAPI + Uvicorn + SQLite（WAL 模式 + 幂等 Schema 自动迁移）+ Pillow
- **前端**：原生 HTML5 / ES6 Module + Web Admin HIG 标准 CSS（`hig/tokens/hig-tokens.css` → `hig/styles/hig-base.css` → `hig/styles/hig-components.css`）+ PWA Manifest
- **默认监听**：`0.0.0.0:8080`（环境变量 `JF_HOST`、`JF_PORT`、`JF_DATA_DIR` 可覆盖）

```text
/root/JF/
├── .dockerignore               # Docker 构建上下文忽略清单（排除非运行时资产）
├── .env.example                # Docker 与主机共用环境变量模板
├── .github/
│   └── workflows/
│       └── release.yml         # GitHub Actions 自动测试、推 GHCR 镜像与打离线/在线发布包
├── .hygieneignore              # 代码卫生扫描白名单（排除上游 hig/ 资产）
├── AGENTS.md                   # Web Admin HIG 工程规范约束
├── Dockerfile                  # python:3.12-slim 运行时镜像（含时区、非 root 降权与健康检查）
├── docker-compose.yml          # 成品镜像部署编排（含可选 --profile nginx HTTPS 反代）
├── README.md                   # 双模式（Docker/主机）离线/在线部署、反代与备份手册
├── requirements.txt            # Python 依赖范围声明
├── requirements.lock           # 精确锁定依赖版本
├── run.sh                      # 通用主机启动脚本（自动加载 .env 与反代参数）
├── deploy/
│   ├── build-release.sh        # 本地/CI 共用发布包构建脚本（主机在线/离线、Docker 离线）
│   ├── deploy-docker.sh        # Docker 目标主机一键部署/升级脚本（自动识别离线镜像或拉取）
│   ├── docker-entrypoint.py    # 容器启动入口：对齐 /app/data 权限、设 umask 0077 并降权运行
│   ├── install-host.sh         # 主机一键安装/升级/卸载脚本（自动识别 wheelhouse 离线安装）
│   ├── jf-logbook.service      # 本机 systemd 常驻守护配置（兼容保留）
│   ├── jf-logbook.service.tpl  # 通用参数化 systemd 模板（供 install-host.sh 渲染）
│   └── nginx/
│       ├── jf-logbook.conf     # 宿主机 Nginx HTTPS/HTTP 反向代理模板
│       └── docker-nginx.conf   # Docker Compose Nginx Profile 反向代理模板
├── docs/
│   ├── ARCHITECTURE.md         # 本架构与 API 契约文档
│   └── DEPLOYMENT.md           # 双模式生产部署、Nginx 反代、迁移与排障手册
├── hig/                        # Web Admin HIG 官方令牌与样式资产
│   ├── tokens/hig-tokens.css
│   └── styles/{hig-base.css, hig-components.css}
├── backend/
│   ├── __init__.py
│   ├── assets/
│   │   └── fonts/
│   │       ├── NotoSansSC-Regular.ttf # 内置开源思源黑体 Regular（纯离线 A4 PDF 中文子集嵌入）
│   │       └── OFL.txt                # SIL Open Font License 1.1 开源字体许可声明
│   ├── config.py               # 路径、安全与上传限制配置
│   ├── database.py             # SQLite WAL 初始化、权限收紧、幂等迁移与默认管理员初始化
│   ├── security.py             # PBKDF2 密码哈希、等耗时校验、有界双桶限流、CSRF 校验
│   ├── schemas.py              # Pydantic 请求/响应模型（含严格日历校验与列表响应模型）
│   ├── deps.py                 # 认证依赖、RBAC 守卫、日期校验与公用日志组装
│   ├── routers/
│   │   ├── __init__.py
│   │   ├── auth.py             # 登录、登出、当前用户、改密
│   │   ├── users.py            # 人员账号管理（仅 admin）
│   │   ├── rooms.py            # 机房位置管理（仅 admin 变更）
│   │   ├── logs.py             # 巡检日志 CRUD、日历、趋势、读数参考、闭环、打印、CSV
│   │   └── photos.py           # 照片异步上传、说明修改、删除与鉴权流式输出
│   ├── services/
│   │   ├── __init__.py
│   │   ├── image_service.py    # 图片防炸弹校验、EXIF 纠偏、原图与缩略图落盘
│   │   ├── inspection_service.py # 星期计算、异常计数、分机房趋势、防公式注入 CSV 导出
│   │   └── pdf_service.py      # 纯 Python (ReportLab) 标准 A4《机房日志》单篇/批量 PDF 生成
│   └── main.py                 # FastAPI 应用装配、安全响应头中间件、路由与静态资源挂载
├── frontend/
│   ├── index.html              # 响应式单页应用（PC 侧栏 + 移动端底部栏 + 批量打印区）
│   ├── manifest.json           # PWA 清单
│   ├── icon.svg                # 应用图标
│   ├── app.css                 # 业务扩展样式（100% --hig-* 令牌，含日历、趋势图、A4 批量打印）
│   └── js/                     # 原生 ES Module 分层模块（零构建依赖）
│       ├── state.js            # 常量定义、全局状态、路由与通用格式化工具
│       ├── api.js              # 统一请求封装（含 CSRF 头）、请求序列防竞态、会话清理
│       ├── ui.js               # 单槽位 Toast、弹窗焦点陷阱、主题、侧栏提示、悬浮行菜单
│       ├── calendar_trends.js  # 月度打卡日历（未检/漏检区分）与 SVG 趋势图
│       ├── journal.js          # 手账卡片时间轴、固定列宽表格、Option A 分页
│       ├── detail_print.js     # 《机房日志》还原详情、异常闭环、灯箱、月度批量打印
│       ├── editor.js           # 巡检填报、异常备注引导、上次抄表提示、水印压缩与逐张续传
│       ├── admin.js            # 机房管理与人员管理（HIG 2 直出 + 悬浮 ··· 菜单）
│       └── main.js             # 应用入口、Hash 路由分发与事件绑定
├── tests/
│   └── test_api.py             # 端到端接口、安全防护、权限、迁移自动化测试
└── data/                       # 运行时持久化目录（0700，Git 忽略）
    ├── jf_logbook.db           # SQLite 主库（0600）
    └── uploads/YYYY/MM/        # 按年月归档的原图与缩略图
```

---

## 3. 数据库 Schema 设计（SQLite WAL + 幂等迁移）

启用 `PRAGMA foreign_keys = ON;` 与 `PRAGMA journal_mode = WAL;`。`init_db()` 对已存在的 v1.0.0 数据库自动检测并执行幂等 `ALTER TABLE` 补全 v1.1.0 字段。

### 3.1 `users`（用户表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | 用户 ID |
| `username` | TEXT | NOT NULL UNIQUE | 登录账号（3-32 位字母/数字/`_`/`-`/`.`） |
| `display_name` | TEXT | NOT NULL | 姓名（默认代入值班人员签名） |
| `password_hash` | TEXT | NOT NULL | `pbkdf2_sha256$<iter>$<salt>$<digest>` |
| `role` | TEXT | CHECK(`admin`/`inspector`) | 角色 |
| `is_active` | INTEGER | NOT NULL DEFAULT 1 | `1` 启用 / `0` 停用 |
| `must_change_password` | INTEGER | NOT NULL DEFAULT 0 | `1` 提醒修改初始密码 |
| `created_at`, `updated_at` | TEXT | NOT NULL | ISO-8601 本地时间 |

### 3.2 `sessions`（会话表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `token_hash` | TEXT | PK | Cookie 原始令牌的 SHA-256 摘要 |
| `user_id` | INTEGER | NOT NULL FK → `users.id` CASCADE | 所属用户 |
| `expires_at`, `created_at` | TEXT | NOT NULL | ISO-8601 UTC 时间 |
| `user_agent` | TEXT | NOT NULL DEFAULT '' | 登录端标识 |

### 3.2b `rooms`（机房位置表，v1.2.0 新增）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | 机房 ID |
| `name` | TEXT | NOT NULL UNIQUE | 机房名称（1-64 字符，下拉展示主文案） |
| `location` | TEXT | NOT NULL DEFAULT `''` | 楼栋/楼层位置备注（可选） |
| `sort_order` | INTEGER | NOT NULL DEFAULT 0 | 排序权重（越小越靠前） |
| `is_active` | INTEGER | NOT NULL DEFAULT 1 | `1` 启用 / `0` 停用（停用后新建下拉隐藏，历史记录保留） |
| `created_at`, `updated_at` | TEXT | NOT NULL | ISO-8601 本地时间 |

> 首次启动或由旧版本升级时，若 `rooms` 为空，自动创建初始「默认机房」并将存量无 `room_id` 日志全部归属该机房。

### 3.3 `inspection_logs`（机房巡检日志表）

在 v1.1.0 全部字段基础上，新增 **机房外键字段（v1.2.0）**：

| 字段分组 | 字段名 | 类型 / 枚举 | 说明 |
|---|---|---|---|
| 抬头与元信息 | `id`, `room_id` *(v1.2.0, FK → `rooms.id`)*, `inspection_date`, `inspection_time`, `shift_label`, `weekday`, `weather`, `outdoor_temp` | INTEGER / TEXT | 机房归属、巡检日期（建复合索引）、时刻、班次、自动星期、天气、室外温度 |
| 机房环境 | `env_temp`, `env_humidity`, `env_state_note`, `env_clean` (`clean`/`dirty`), `env_clean_note`, `env_alarm` (`none`/`yes`), `env_alarm_note`, `power_voltage`, `power_current`, `power_meter`, `power_note` | TEXT | 机房温湿度、清洁、报警、供电电压/电流/电表及备注 |
| 保障设备 | `ac_status`/`ac_note`, `ups_status`/`ups_note`, `fire_status`/`fire_note`, `pdu_status`/`pdu_note`, `monitor_status`/`monitor_note` | `normal`/`abnormal`, TEXT | 空调、UPS、消防、配电箱、监控 |
| 服务器 | `server_status`/`_note`, `server_clean`/`_note`, `server_alarm`/`_note` | 枚举 + TEXT | 运行状态、清洁、告警 |
| 存储设备 | `storage_status`/`_note`, `storage_clean`/`_note`, `storage_alarm`/`_note` | 枚举 + TEXT | 运行状态、清洁、告警 |
| 网络与安全 | `network_status`/`_note`, `network_clean`/`_note`, `network_alarm`/`_note` | 枚举 + TEXT | 运行状态、清洁、告警 |
| 事件与异常闭环 | `important_events`, `duty_officer`, `abnormal_count` | TEXT / INTEGER | 重要事件、值班签名、自动异常计数（0~16） |
| | `resolution_status` *(v1.1.0)* | TEXT (`none`/`pending`/`resolved`) | 无异常=`none`；含异常新建=`pending`；处理完毕=`resolved` |
| | `resolution_note` *(v1.1.0)* | TEXT NOT NULL DEFAULT `''` | 异常处理闭环说明 |
| | `resolved_by` *(v1.1.0)* | INTEGER NULL FK → `users.id` | 闭环处理人 ID |
| | `resolved_at` *(v1.1.0)* | TEXT NULL | 闭环处理时间 |
| 审计字段 | `created_by`, `updated_by`, `created_at`, `updated_at` | INTEGER / TEXT | 真实创建人、最后编辑人及时间戳 |

### 3.4 `inspection_photos`（现场照片表）

`id`, `log_id` (FK CASCADE), `file_path`, `thumb_path`, `original_name`, `mime_type`, `file_size`, `width`, `height`, `caption`, `sort_order`, `uploaded_by`, `created_at`。

---

## 4. REST API 契约规范

基础前缀：`/api`，除 `/api/health` 与 `/api/auth/login` 外均需有效 `jf_session` Cookie。

### 4.1 健康检查、认证、人员与机房管理

- `GET /api/health` → `200 { "status": "ok", "version": "1.3.0" }`
- `POST /api/auth/login` (`{ username, password, remember_me }`) → `200 { user }` + Set-Cookie（限流 10 次 / 5 分钟）
- `POST /api/auth/logout` → `200 { "ok": true }`
- `GET /api/auth/me` → `200 { user }`
- `PUT /api/auth/password` (`{ current_password, new_password }`) → `200 { user }`
- `GET /api/users` / `POST /api/users` / `PATCH /api/users/{id}` / `POST /api/users/{id}/reset-password`（仅 `admin`）
- **机房管理接口（v1.2.0）**：
  - `GET /api/rooms?include_inactive=false`（登录可查）→ `200 { items: RoomOut[], total }`
  - `POST /api/rooms`（仅 `admin`）(`{ name, location?, sort_order? }`) → `201 RoomOut`（重名返回 `409`）
  - `PATCH /api/rooms/{id}`（仅 `admin`）(`{ name?, location?, sort_order?, is_active? }`) → `200 RoomOut`（禁止停用唯一启用机房）
  - `DELETE /api/rooms/{id}`（仅 `admin`）→ `200 { "ok": true }`（仅无关联日志且非唯一启用机房时允许物理删除，否则 `400` 引导改为停用）

### 4.2 巡检日志与 P0/P1/多机房接口

| 方法 | 路径 | 权限 | 请求参数 / 请求体 | 成功响应 |
|---|---|---|---|---|
| `GET` | `/api/logs` | 登录 | `month`, `date`, `room_id`, `status=all\|normal\|abnormal\|pending\|resolved`, `q`, `page`, `page_size` | `200 { items: LogSummary[], total, page, page_size, summary }` |
| `GET` | `/api/logs/check-date` | 登录 | `date=YYYY-MM-DD`, `room_id?` | `200 { date, room_id, count, logs: [...] }` |
| `GET` | `/api/logs/latest-readings` *(v1.1.0)* | 登录 | `room_id?` | `200 { found, room_id, inspection_date, env_temp, env_humidity, power_voltage, power_current, power_meter }` |
| `GET` | `/api/logs/calendar` *(v1.1.0)* | 登录 | `month=YYYY-MM`, `room_id?` | `200 { month, room_id, days: { "YYYY-MM-DD": { count, abnormal_count, pending_count, resolved_count, latest_log_id } } }` |
| `GET` | `/api/logs/trends` *(v1.1.0)* | 登录 | `month=YYYY-MM`（可选）, `room_id?` | `200 { month, room_id, points: [{ date, time, room_id, room_name, env_temp, env_humidity, power_meter, power_delta, abnormal_count }] }` |
| `GET` | `/api/logs/batch-print` *(v1.1.0)* | 登录 | `month=YYYY-MM`, `room_id?`, `status`, `q`, `order=asc\|desc` | `200 { month, room_id, total, items: LogDetail[] }`（上限 100 篇/次） |
| `GET` | `/api/logs/batch-export.pdf` *(v1.3.2)* | 登录 | `month=YYYY-MM`, `room_id?`, `status`, `q`, `order=asc\|desc`, `inline?` | `200 application/pdf`（整月/筛选 1:1 官方纸质《机房日志》标准 A4 多页装订 PDF，含附图，上限 100 篇/次；无数据时返回 `404`） |
| `GET` | `/api/logs/export.csv` | 登录 | `month`, `room_id?`, `status`, `q` | `200 text/csv; charset=utf-8`（含 UTF-8 BOM + 机房位置列 + 闭环状态列） |
| `POST` | `/api/logs` | 登录 | `LogPayload`（含 `room_id`） | `201 LogDetail` |
| `GET` | `/api/logs/{id}` | 登录 | - | `200 LogDetail` |
| `GET` | `/api/logs/{id}/export.pdf` *(v1.3.2)* | 登录 | `inline?` | `200 application/pdf`（单篇 1:1 官方纸质《机房日志》标准 A4 PDF，思源黑体纯黑实体线排版，与桌面 `@media print` 1:1 对齐） |
| `PUT` | `/api/logs/{id}` | 创建人（限提交当天）或管理员 | `LogPayload`（含 `room_id`） | `200 LogDetail` |
| `POST` | `/api/logs/{id}/resolve` *(v1.1.0)* | 登录（支持跨天闭环） | `{ status: "pending"\|"resolved", note: str }` | `200 LogDetail`（仅 `abnormal_count > 0` 的日志可操作） |
| `DELETE` | `/api/logs/{id}` | 创建人（限提交当天）或管理员 | - | `200 { "ok": true }`（同步删除磁盘照片） |

`LogSummary` 与 `LogDetail` 同步包含机房字段（`room_id`, `room_name`, `room_location`）及闭环字段（`resolution_status`, `resolution_note`, `resolved_by`, `resolved_by_name`, `resolved_at`）。  
`summary` 统计包含 `pending_count`（待闭环异常条数）。

### 4.3 现场照片接口

- `POST /api/logs/{id}/photos` (`multipart/form-data`: `files`, `captions`) → `201 { photos: PhotoOut[] }`
- `PATCH /api/photos/{photo_id}` (`{ caption }`) → `200 PhotoOut`
- `DELETE /api/photos/{photo_id}` → `200 { "ok": true }`
- `GET /api/photos/{photo_id}/file` & `/thumb`（需登录 Cookie 鉴权）

---

## 5. 前端路由与 Web Admin HIG 合规契约

1. **Hash 路由约定**：
   - `#journal`：手账主页（默认）
   - `#log/<id>`：指定日志详情页
   - `#create` / `#create/<YYYY-MM-DD>`：新建巡检（支持预填指定漏检日期）
   - `#edit/<id>`：编辑指定日志
   - `#print`：月度批量 A4 打印预览视图
   - `#rooms`：机房管理页（仅 `admin`）
   - `#users`：人员管理页（仅 `admin`）
2. **Web Admin HIG 与移动端响应式契约**：
   - 严格引入 `hig-tokens.css` → `hig-base.css` → `hig-components.css`；`frontend/` 零硬编码色值（含 SVG 趋势图全部使用 CSS `var(--hig-*)`）。
   - 所有按钮文案采用明确**动词 + 宾语**；破坏性弹窗遵守 **Plan B**（`[取消] [确认删除]`，初始焦点 `[取消]`）；表单保持 20px `.hig-field-msg` 零 CLS；单槽位 Toast 原位更新；绝不修改 `html/body` 的 `overflow: hidden`；全站抽屉/弹窗/照片灯箱接入轻量 `history.pushState`/`popstate` 接管，支持手机全面屏边缘侧滑返回直接关闭弹层而不退出系统（右侧抽屉同时支持向右轻滑关闭）。
   - **移动端导航、筛选与打印导出契约（`< 768px`）**：
     - 底部主导航栏（`巡检手账` / `+ 新增巡检` / `我的账号`）仅在一级视图（`journal`、`rooms`、`users`）显示；进入二级任务视图（`editor`、`detail`、`print`）通过 `body[data-view]` 自动隐藏主导航栏，释放竖屏阅读空间并避免填表页误触跳出。填表页操作区（左对齐 `[保存日志] [取消]`）在移动端升级为底部吸顶毛玻璃动作条并适配安全区；`.jf-mobile-tab-primary` 在任何状态下均锁定 `--hig-text-on-accent` 保持高对比度。
     - **极简首屏与按需异常提醒**：主页不放置重复的静态 KPI 卡片，仅在当前筛选范围内存在待闭环异常（`pending_count > 0`）时动态展示一条可一键筛选的待闭环提醒横幅，正常状态下零额外占屏。
     - **手账/表格切换与紧凑筛选**：手机端隐藏 9 列宽的 PC 表格切换器（`.jf-desktop-only`），固定展示手账卡片时间轴；筛选栏在 `< 768px` 收紧为 2 列网格以减少首屏纵向占用。
     - **全端统一 1:1 官方纸质《机房日志》A4 模板**：后端纯 Python ReportLab（内置开源思源黑体 `NotoSansSC-Regular.ttf`）与桌面浏览器原生 `@media print`（`window.print()`，零下载劫持、毫秒弹窗）严格共用同一套 1:1 纸质单尺寸契约——A4 `12mm 14mm` 页边距、居中标题 `机房日志`（宽字距）、居中收拢 5 列等距精简抬头（去除具体时分与班次括号）、`<colgroup>` 锁定 `19%/21%/28%/32%` 黄金四列与柔和实体线框、`22mm` 竖线对齐双列矢量方框勾选与「湿度：」、内嵌 `74mm`（有图 `26mm`）闭合底行「重要事件记载：」、右下角 `36mm` 实线下划线「值班人员」签字。手机端一键 `导出 A4 PDF` 兼容所有移动端下载/无线打印，桌面端同时提供秒弹 `打印` 与 `导出 A4 PDF`。
   - **日志详情移动端零横向滚动**：PC 端（`>= 768px`）与 `@media print`（单篇/批量 A4 打印）完整保留纸质《机房日志》四列表格；手机端（`< 768px` 屏幕态）自动切换为**零横向滚动的竖向分组清单**（按五大模块使用 `--hig-bg-subtle` 分块、环境/电力采用 2 列紧凑读数网格、16 项状态左名右徽章 + 异常行淡红高亮 + 备注自动换行），彻底避免横向拖动与系统边缘返回手势冲突。
   - 打印样式 `@media print` 区分单篇打印与月度批量打印（`body[data-print-mode="batch"]`），批量模式每篇日志末尾强制分页装订。

---

## 6. 双模式部署、离线交付与 CI 自动出包规范

为满足「目标服务器无需 `git clone` 源码、在线与纯离线内网环境全覆盖、以 x86_64 Linux 为主」的运维要求，系统实行**构建与部署分离**，Docker 与主机模式共享同一份 `.env` 契约与同一份 `data/` 持久化目录结构。

### 6.1 统一环境变量契约（`.env.example`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `TZ` | `Asia/Shanghai` | 运行时区（保障 `now_iso()` 与打卡日历“未检/漏检”零时差） |
| `JF_IMAGE` | `ghcr.io/windtobeone/jf:latest` | Docker Compose 使用的成品镜像（离线模式自动对齐导入标签） |
| `JF_BIND_IP` | `0.0.0.0` | Docker 宿主机端口映射地址（前挂宿主机 Nginx 时改为 `127.0.0.1`） |
| `JF_HOST` | `0.0.0.0` | 主机进程监听地址（前挂本机 Nginx 时改为 `127.0.0.1`） |
| `JF_PORT` | `8080` | 对外服务监听端口 |
| `JF_DATA_DIR` | `./data` | 宿主机数据目录（容器内固定 `/app/data` 并挂载自宿主机 `./data`） |
| `JF_ADMIN_USERNAME` / `JF_ADMIN_PASSWORD` | `admin` / `Admin@123456` | 仅数据库首次初始化时生效 |
| `JF_COOKIE_SECURE` | `0` | 启用 HTTPS 反向代理后设为 `1` |
| `JF_PROXY_HEADERS` | `0` | 位于 Nginx 等反代后方时设为 `1`（启用 Uvicorn `--proxy-headers`） |
| `JF_FORWARDED_ALLOW_IPS` | `127.0.0.1` | 受信反代 IP/CIDR（如本机 `127.0.0.1` 或 Docker 内网网段） |
| `JF_ENABLE_DOCS` | `0` | 生产默认关闭 OpenAPI 文档页 |

### 6.2 Docker 部署契约（成品镜像 + 离线/在线通用）

- **单进程 & 只读根文件系统**：容器固定以 `--workers 1` 运行 Uvicorn（匹配 SQLite WAL 与内存限流器），`docker-compose.yml` 启用 `read_only: true`、`tmpfs: [/tmp]`、`security_opt: [no-new-privileges:true]`，仅 `/app/data` 挂载持久化卷。
- **权限对齐与非 `root` 降权**：`deploy/docker-entrypoint.py` 启动时校验/创建 `/app/data` 及 `/app/data/uploads`，统一属主为 `jf:jf`（默认 UID/GID `1000:1000`）并收紧至 `0700`、设 `umask 0077`，随后通过 `os.setgid`/`os.setuid`/`os.execvp` 降权接管 PID 1 运行 Uvicorn，确保 `SIGTERM` 优雅关闭 SQLite 连接。
- **内置健康检查**：`Dockerfile` 内置纯 Python `urllib.request` 探针检测 `http://127.0.0.1:8080/api/health`，不依赖额外 `curl` 工具。
- **一键部署脚本**：`deploy/deploy-docker.sh` 自动检测同目录 `image/*.tar.gz` 离线镜像（有则 `docker load`，无则 `docker compose pull`），自动按 `.env.example` 初始化 `.env`（不覆盖已有配置），拉起服务并探活；支持 `--with-nginx` 启用内置 Nginx HTTPS Profile。

### 6.3 通用主机部署契约（离线 wheelhouse / 在线双适配）

- **一键安装与平滑升级**：`deploy/install-host.sh` 兼容任意 `systemd` Linux（x86_64），支持 `--port`、`--bind`、`--user`（默认创建无登录系统用户 `jf`）、`--data-dir`、`--pip-mirror`、`--uninstall`。
- **离线自动探测**：若发布包根目录存在 `wheelhouse/`，自动以 `pip install --no-index --find-links=<dir>/wheelhouse` 执行纯离线安装；否则在线安装（优先 `requirements.lock`，Python 小版本不匹配时自动回退 `requirements.txt`）。
- **幂等保数据**：重复执行安装升级或卸载时，严禁覆盖或删除已存在的 `.env` 与 `data/` 目录。

### 6.4 Nginx 反向代理契约

提供宿主机版（`deploy/nginx/jf-logbook.conf`）与容器版（`deploy/nginx/docker-nginx.conf`）两套可选配置：
- `client_max_body_size 15m;`（适配单张 10MB 照片 + 表单负载）；
- `proxy_set_header Host $http_host;`（保障后端同源 CSRF 校验通过）；
- `X-Real-IP`、`X-Forwarded-For`、`X-Forwarded-Proto` 透传（配合 `JF_PROXY_HEADERS=1` 保障真实客户端 IP 限流）；
- `server_tokens off;`、TLS 1.2/1.3、HSTS（仅 HTTPS）、`proxy_read_timeout 60s`。

### 6.5 GitHub Actions 自动出包流水线（`.github/workflows/release.yml`）

触发条件：推送 `v*` 标签或手动 `workflow_dispatch`。执行流程：
1. **质量门禁**：在 Python 3.12 环境运行 `pytest -v`，失败直接中止。
2. **Docker 镜像构建与推送**：构建 `linux/amd64` 镜像并推送 `ghcr.io/<owner>/jf:<tag>` 及 `:latest`。
3. **离线与在线交付包生成**（由 `deploy/build-release.sh` 统一封装）并上传 GitHub Releases + `SHA256SUMS.txt`：
   - `jf-logbook-docker-offline-amd64-<ver>.tar.gz`（离线应用镜像 + Compose + 一键脚本 + Nginx 模板）
   - `jf-logbook-docker-nginx-offline-amd64-<ver>.tar.gz`（可选离线 Nginx 镜像附加包）
   - `jf-logbook-host-offline-py312-amd64-<ver>.tar.gz` 与 `jf-logbook-host-offline-py311-amd64-<ver>.tar.gz`（纯离线主机包，内置 `wheelhouse/`）
   - `jf-logbook-host-online-<ver>.tar.gz`（轻量通用主机包，跨 Python 3.10~3.13）

### 6.6 双模式互迁与单活原则

- **无缝迁移**：停用旧实例（保证 SQLite WAL 检查点落盘）后，直接拷贝 `data/` 目录至新模式的 `data/` 路径即可启动，数据库结构与上传照片路径 100% 兼容。
- **单活约束**：同一份 `data/jf_logbook.db` 同一时间仅允许一个主机进程或一个容器独占访问。
