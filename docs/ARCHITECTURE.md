# 机房巡检手账（JF Inspection Logbook）架构与 API 契约文档

> 版本：v1.1.0（P0 + P1 全量升级版）  
> 状态：定稿（与前后端代码 100% 同步）  
> 设计规范：Web Admin HIG（Apple Minimal High-Translucency / Sky Blue `#2B7DE9` / 36px Comfortable / Mobile-First 响应式）

---

## 1. 系统目标与核心业务规则

构建一套面向机房运维团队的**在线机房巡检手账系统**，兼顾**手机端机房现场拍照填报**与**桌面端查阅/趋势分析/A4 纸质表打印归档**：

1. **100% 还原纸质《机房日志》表单**
   - 抬头：巡检日期（自动推算星期）、巡检时间、班次标签、天气、室外温度、值班人员签名。
   - 五大检查模块（共 16 项状态判定 + 2 组环境/电力抄表 + 每行独立备注）：
     1. **机房环境**：机房温度/湿度、机房清洁情况（干净/不干净）、重要报警信息（无/有）、供电电压/供电电流/电表值。
     2. **保障设备运行情况**：空调、UPS、消防系统、配电箱、监控系统（均为 正常/不正常）。
     3. **服务器运行情况**：设备运行状态、设备清洁、设备告警信息。
     4. **存储设备运行情况**：设备运行状态、设备清洁、设备告警信息。
     5. **网络与安全系统运行情况**：设备运行状态、设备清洁、设备告警信息。
   - 底部：重要事件记载、现场照片画廊（1~12 张，每张可选填说明）。
2. **一日记录策略（默认 1 条，允许特殊多条）与月度打卡日历**
   - 数据库允许同一日期存在多条记录（按 `inspection_date DESC, inspection_time DESC, id DESC` 排序）。
   - 主页内置可折叠**月度打卡日历**（🟢 正常 / 🔴 待闭环异常 / 🟡 已闭环异常 / 🔵 今日未检 / ⚪ 过去漏检）：仅严格早于今日（`< 今天`）且无记录的日期判定为「漏检」并计入漏检统计；今日未打卡标为「未检」（不计入漏检），点击日期可快速过滤当日记录、登记今日巡检或一键补录漏检日期。
   - 新建巡检时实时查询当日已有记录数，若有记录则弹出温和提醒；同时自动拉取**上次抄表读数**（机房温湿度、电压、电流、电表值）作为 `.hig-field-msg` 内联参考提示，防止误抄。
3. **异常项引导备注与运维闭环跟踪**
   - 表单中任一检查项被选为异常（不正常/不干净/有）时，自动高亮提示填写该行备注并聚焦空备注框，避免交接班缺失故障细节。
   - 含异常项的日志自动进入 `pending`（待闭环）状态；运维团队任意已登录人员可在详情页补充处理说明并标记为 `resolved`（已闭环），或重新打开为 `pending`，完整留痕处理人与处理时间。
4. **手机端现场拍照、可选水印与分张进度上传**
   - 原生 `<input type="file" accept="image/*">` 双入口：「现场拍照（后置摄像头）」与「相册多选」，内网 HTTP 下 100% 可用。
   - 前端上传前使用 Canvas 自动缩放压缩（长边上限 `1920px`，JPEG 质量 `0.82`），并支持开关**「照片自动叠加时间与签名水印」**（默认开启，右下角叠加 `日期时间 · 值班人 · 机房巡检`）。
   - 保存日志时采用**逐张上传 + 实时进度反馈**（如 `正在上传照片 2 / 5`），若某张因弱网失败，已成功照片保留入库，失败照片留在队列可直接重试。
   - 服务端使用 Pillow 校验真实图片格式、校正 EXIF 旋转方向、生成 `480px` 缩略图与原图归档存储。
5. **Hash 路由、温湿度/电表趋势图与整月批量 A4 打印**
   - 前端接入标准 Hash 路由（`#journal` / `#log/:id` / `#create` / `#create/:date` / `#edit/:id` / `#users` / `#print`），完美兼容手机左滑返回键、页面刷新保持定位与日志直链分享。
   - 主页提供可折叠**月度温湿度 & 用电量趋势图**（纯 SVG + `--hig-*` 令牌，零第三方图表依赖），展示机房温湿度曲线与电表日增量。
   - 支持单篇 A4 纸质还原打印与**整月批量 A4 打印装订版**（按日期正序排列，每篇日志自动分页 `page-break-after: always`）。
6. **账号鉴权、安全防护与常驻守护**
   - 关闭公开注册，仅管理员可在「人员管理」中新增/停用账号与重置密码；服务端 SQLite Session + `HttpOnly; SameSite=Lax` Cookie（7 天 / 30 天）；图片接口全链路鉴权；登录滑动窗口防爆破限流。
   - 提供标准 `systemd` 服务单元 `deploy/jf-logbook.service` 实现开机自启与崩溃自动拉起。

---

## 2. 技术栈与目录结构

- **后端**：Python 3.12 + FastAPI + Uvicorn + SQLite（WAL 模式 + 幂等 Schema 自动迁移）+ Pillow
- **前端**：原生 HTML5 / ES6 Module + Web Admin HIG 标准 CSS（`hig/tokens/hig-tokens.css` → `hig/styles/hig-base.css` → `hig/styles/hig-components.css`）+ PWA Manifest
- **默认监听**：`0.0.0.0:8080`（环境变量 `JF_HOST`、`JF_PORT`、`JF_DATA_DIR` 可覆盖）

```text
/root/JF/
├── AGENTS.md                   # Web Admin HIG 工程规范约束
├── README.md                   # 部署、运维、systemd 与备份手册
├── requirements.txt            # Python 依赖清单
├── run.sh                      # 服务启动脚本
├── deploy/
│   └── jf-logbook.service      # systemd 常驻守护服务配置
├── docs/
│   └── ARCHITECTURE.md         # 本架构与 API 契约文档
├── hig/                        # Web Admin HIG 官方令牌与样式资产
│   ├── tokens/hig-tokens.css
│   └── styles/{hig-base.css, hig-components.css}
├── backend/
│   ├── __init__.py
│   ├── config.py               # 路径、端口、安全与上传限制配置
│   ├── database.py             # SQLite WAL 初始化、建表、幂等字段迁移与默认管理员初始化
│   ├── security.py             # PBKDF2 密码哈希、Session 管理、登录限流
│   ├── schemas.py              # Pydantic 请求/响应模型
│   ├── services/
│   │   ├── __init__.py
│   │   ├── image_service.py    # 图片真伪校验、EXIF 纠偏、原图与缩略图落盘
│   │   └── inspection_service.py # 星期计算、异常计数、数值解析趋势、CSV 导出
│   └── main.py                 # FastAPI 应用入口与全部 REST API
├── frontend/
│   ├── index.html              # 响应式单页应用（PC 侧栏 + 移动端底部栏 + 批量打印区）
│   ├── manifest.json           # PWA 清单
│   ├── icon.svg                # 应用图标
│   ├── app.css                 # 业务扩展样式（100% --hig-* 令牌，含日历、趋势图、A4 批量打印）
│   └── app.js                  # Hash 路由、日历、趋势图、异常闭环、水印分张上传、灯箱、人员管理
├── tests/
│   └── test_api.py             # 端到端接口、权限、迁移与 P0/P1 全功能自动化测试
└── data/                       # 运行时持久化目录（Git 忽略）
    ├── jf_logbook.db           # SQLite 主库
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

### 3.3 `inspection_logs`（机房巡检日志表）

在 v1.0.0 全部纸质表字段基础上，新增 **异常闭环跟踪字段（v1.1.0）**：

| 字段分组 | 字段名 | 类型 / 枚举 | 说明 |
|---|---|---|---|
| 抬头与元信息 | `id`, `inspection_date`, `inspection_time`, `shift_label`, `weekday`, `weather`, `outdoor_temp` | INTEGER / TEXT | 巡检日期（建索引）、时刻、班次、自动星期、天气、室外温度 |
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

### 4.1 健康检查、认证与人员管理

- `GET /api/health` → `200 { "status": "ok", "version": "1.1.0" }`
- `POST /api/auth/login` (`{ username, password, remember_me }`) → `200 { user }` + Set-Cookie（限流 10 次 / 5 分钟）
- `POST /api/auth/logout` → `200 { "ok": true }`
- `GET /api/auth/me` → `200 { user }`
- `PUT /api/auth/password` (`{ current_password, new_password }`) → `200 { user }`
- `GET /api/users` / `POST /api/users` / `PATCH /api/users/{id}` / `POST /api/users/{id}/reset-password`（仅 `admin`）

### 4.2 巡检日志与 P0/P1 扩展接口

| 方法 | 路径 | 权限 | 请求参数 / 请求体 | 成功响应 |
|---|---|---|---|---|
| `GET` | `/api/logs` | 登录 | `month`, `date`, `status=all\|normal\|abnormal\|pending\|resolved`, `q`, `page`, `page_size` | `200 { items: LogSummary[], total, page, page_size, summary }` |
| `GET` | `/api/logs/check-date` | 登录 | `date=YYYY-MM-DD` | `200 { date, count, logs: [...] }` |
| `GET` | `/api/logs/latest-readings` *(v1.1.0)* | 登录 | - | `200 { found, inspection_date, env_temp, env_humidity, power_voltage, power_current, power_meter }` |
| `GET` | `/api/logs/calendar` *(v1.1.0)* | 登录 | `month=YYYY-MM` | `200 { month, days: { "YYYY-MM-DD": { count, abnormal_count, pending_count, resolved_count, latest_log_id } } }` |
| `GET` | `/api/logs/trends` *(v1.1.0)* | 登录 | `month=YYYY-MM`（可选，默认近 30 条） | `200 { month, points: [{ date, time, env_temp, env_humidity, power_meter, power_delta, abnormal_count }] }` |
| `GET` | `/api/logs/batch-print` *(v1.1.0)* | 登录 | `month=YYYY-MM`, `status`, `q`, `order=asc\|desc` | `200 { month, total, items: LogDetail[] }`（上限 100 篇/次） |
| `GET` | `/api/logs/export.csv` | 登录 | `month`, `status`, `q` | `200 text/csv; charset=utf-8`（含 UTF-8 BOM + 闭环状态列） |
| `POST` | `/api/logs` | 登录 | `LogPayload` | `201 LogDetail` |
| `GET` | `/api/logs/{id}` | 登录 | - | `200 LogDetail` |
| `PUT` | `/api/logs/{id}` | 创建人或管理员 | `LogPayload` | `200 LogDetail` |
| `POST` | `/api/logs/{id}/resolve` *(v1.1.0)* | 登录 | `{ status: "pending"\|"resolved", note: str }` | `200 LogDetail`（仅 `abnormal_count > 0` 的日志可操作） |
| `DELETE` | `/api/logs/{id}` | 创建人或管理员 | - | `200 { "ok": true }`（同步删除磁盘照片） |

`LogSummary` 与 `LogDetail` 同步包含闭环字段：`resolution_status`, `resolution_note`, `resolved_by`, `resolved_by_name`, `resolved_at`。  
`summary` 统计新增 `pending_count`（待闭环异常条数）。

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
   - `#users`：人员管理页（仅 `admin`）
2. **Web Admin HIG 铁律**：
   - 严格引入 `hig-tokens.css` → `hig-base.css` → `hig-components.css`；`frontend/` 零硬编码色值（含 SVG 趋势图全部使用 CSS `var(--hig-*)`）。
   - 所有按钮文案采用明确**动词 + 宾语**；破坏性弹窗遵守 **Plan B**（`[取消] [确认删除]`，初始焦点 `[取消]`）；表单保持 20px `.hig-field-msg` 零 CLS；单槽位 Toast 原位更新；绝不修改 `html/body` 的 `overflow: hidden`。
   - 打印样式 `@media print` 区分单篇打印与月度批量打印（`body[data-print-mode="batch"]`），批量模式每篇日志末尾强制分页装订。
