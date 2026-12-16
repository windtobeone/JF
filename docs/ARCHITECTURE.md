# 机房巡检手账（JF Inspection Logbook）架构与 API 契约文档

> 版本：v1.0.0  
> 状态：定稿（与前后端代码 100% 同步）  
> 设计规范：Web Admin HIG（Apple Minimal High-Translucency / Sky Blue `#2B7DE9` / 36px Comfortable / Mobile-First 响应式）

---

## 1. 系统目标与核心业务规则

构建一套面向机房运维团队的**在线机房巡检手账系统**，兼顾**手机端机房现场拍照填报**与**桌面端查阅/管理/A4 纸质表打印归档**：

1. **100% 还原纸质《机房日志》表单**
   - 抬头：巡检日期（自动推算星期）、巡检时间、班次标签、天气、室外温度、值班人员签名。
   - 五大检查模块（共 16 项状态判定 + 2 组环境/电力抄表 + 每行独立备注）：
     1. **机房环境**：机房温度/湿度、机房清洁情况（干净/不干净）、重要报警信息（无/有）、供电电压/供电电流/电表值。
     2. **保障设备运行情况**：空调、UPS、消防系统、配电箱、监控系统（均为 正常/不正常）。
     3. **服务器运行情况**：设备运行状态、设备清洁、设备告警信息。
     4. **存储设备运行情况**：设备运行状态、设备清洁、设备告警信息。
     5. **网络与安全系统运行情况**：设备运行状态、设备清洁、设备告警信息。
   - 底部：重要事件记载、现场照片画廊（1~12 张，每张可选填说明）。
2. **一日记录策略（默认 1 条，允许特殊多条）**
   - 数据库允许同一日期存在多条记录（按 `inspection_date DESC, inspection_time DESC, id DESC` 排序）。
   - 前端新建巡检时实时查询当日已有记录数；若当日已有记录，顶部展示温和提醒（可直达查看已有记录，也可选择班次如「复检 / 晚班 / 故障排查」继续新增）。
3. **手机端现场拍照与弱网优化**
   - 原生 `<input type="file" accept="image/*">` 双入口：「现场拍照（优先后置摄像头）」与「相册多选」，内网 HTTP 下 100% 可用。
   - 前端上传前使用 Canvas 自动缩放压缩（长边上限 `1920px`，JPEG 质量 `0.82`），减少机房弱网传输失败。
   - 服务端使用 Pillow 校验真实图片格式、校正 EXIF 旋转方向、生成 `480px` 缩略图与原图归档存储。
   - 表单草稿按用户自动暂存于 `localStorage`，防止手机切换系统相机时浏览器重载导致已填内容丢失。
4. **账号鉴权与安全防护**
   - 关闭公开注册，仅管理员可在「人员管理」中新增/停用账号与重置密码。
   - 角色权限：
     - `admin`（管理员）：全部日志查看/新建/编辑/删除、CSV 导出、人员账号管理。
     - `inspector`（值班人员）：全部日志查看（便于交接班）、新建日志、编辑/删除**本人创建**的日志、修改本人密码。
   - 签名自动代入：新建日志时默认代入当前登录账号 `display_name` 作为 `duty_officer`，且服务端强制记录真实提交人 `created_by`（不可篡改）。
   - 会话管理：服务端 SQLite Session + `HttpOnly; SameSite=Lax` Cookie（默认 7 天，勾选「记住登录」30 天）；停用账号或重置密码立即失效该用户所有会话。
   - 图片鉴权：图片原图与缩略图均通过受保护 API 输出，未登录请求返回 `401`。
   - 防刷保护：登录接口内置内存滑动窗口限流（单 IP+账号 5 分钟内最多失败 10 次）；上传接口强制校验单图大小（≤ 10MB）、单篇上限（≤ 12 张）与真实图像魔数。

---

## 2. 技术栈与目录结构

- **后端**：Python 3.12 + FastAPI + Uvicorn + SQLite（WAL 模式）+ Pillow
- **前端**：原生 HTML5 / ES6 Module + Web Admin HIG 标准 CSS（`hig/tokens/hig-tokens.css` → `hig/styles/hig-base.css` → `hig/styles/hig-components.css`）+ PWA Manifest
- **默认监听**：`0.0.0.0:8080`（支持环境变量 `JF_PORT`、`JF_HOST`、`JF_DATA_DIR` 覆盖）

```text
/root/JF/
├── AGENTS.md                   # Web Admin HIG 工程规范约束
├── README.md                   # 部署、运维与备份手册
├── requirements.txt            # Python 依赖清单
├── run.sh                      # 服务启动脚本
├── docs/
│   └── ARCHITECTURE.md         # 本架构与 API 契约文档
├── hig/                        # Web Admin HIG 官方令牌与样式资产
│   ├── tokens/hig-tokens.css
│   └── styles/{hig-base.css, hig-components.css}
├── backend/
│   ├── __init__.py
│   ├── config.py               # 路径、端口、安全与上传限制配置
│   ├── database.py             # SQLite WAL 初始化、建表与默认管理员初始化
│   ├── security.py             # PBKDF2 密码哈希、Session 管理、登录限流
│   ├── schemas.py              # Pydantic 请求/响应模型
│   ├── services/
│   │   ├── __init__.py
│   │   ├── image_service.py    # 图片真伪校验、EXIF 纠偏、原图与缩略图落盘
│   │   └── inspection_service.py # 星期计算、异常计数、CSV 导出
│   └── main.py                 # FastAPI 应用入口与全部 REST API
├── frontend/
│   ├── index.html              # 响应式单页应用（PC 侧栏 + 移动端抽屉/底部快捷栏）
│   ├── manifest.json           # PWA 清单
│   ├── icon.svg                # 应用图标
│   ├── app.css                 # 业务扩展样式（严格复用 --hig-* 令牌，含 @media print A4 还原）
│   └── app.js                  # 认证、时间轴手账、表格视图、图片压缩上传、灯箱、人员管理
├── tests/
│   └── test_api.py             # 端到端接口与权限自动化测试
└── data/                       # 运行时持久化目录（Git 忽略）
    ├── jf_logbook.db           # SQLite 主库
    └── uploads/YYYY/MM/        # 按年月归档的原图与缩略图
```

---

## 3. 数据库 Schema 设计（SQLite WAL）

启用 `PRAGMA foreign_keys = ON;` 与 `PRAGMA journal_mode = WAL;`。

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
| `created_at` | TEXT | NOT NULL | ISO-8601 时间（本地时区） |
| `updated_at` | TEXT | NOT NULL | ISO-8601 时间 |

> 首次启动若 `users` 为空，自动创建初始管理员：账号 `admin`、初始密码 `Admin@123456`（可通过 `JF_ADMIN_PASSWORD` 指定），并标记 `must_change_password = 1`。

### 3.2 `sessions`（会话表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `token_hash` | TEXT | PK | Cookie 原始令牌的 SHA-256 摘要 |
| `user_id` | INTEGER | NOT NULL FK → `users.id` CASCADE | 所属用户 |
| `expires_at` | TEXT | NOT NULL | 过期时间（ISO-8601 UTC） |
| `created_at` | TEXT | NOT NULL | 创建时间 |
| `user_agent` | TEXT | NOT NULL DEFAULT '' | 登录端标识 |

### 3.3 `inspection_logs`（机房巡检日志表）

| 字段分组 | 字段名 | 类型 / 枚举 | 对应纸质表项 |
|---|---|---|---|
| 抬头与元信息 | `id` | INTEGER PK | 日志编号 |
| | `inspection_date` | TEXT (`YYYY-MM-DD`) | 年 / 月 / 日（建索引） |
| | `inspection_time` | TEXT (`HH:MM`) | 巡检时刻 |
| | `shift_label` | TEXT (默认 `日常巡检`) | 巡检类型/班次 |
| | `weekday` | TEXT | 星期（服务端自动计算） |
| | `weather` | TEXT | 天气 |
| | `outdoor_temp` | TEXT | 温度（抬头） |
| 机房环境 | `env_temp`, `env_humidity`, `env_state_note` | TEXT | 机房环境状态：温度 / 湿度 / 备注 |
| | `env_clean`, `env_clean_note` | `clean`/`dirty`, TEXT | 机房清洁情况：干净/不干净 / 备注 |
| | `env_alarm`, `env_alarm_note` | `none`/`yes`, TEXT | 重要报警信息：无/有 / 备注 |
| | `power_voltage`, `power_current`, `power_meter`, `power_note` | TEXT | 供电电压 / 供电电流 / 电表值 / 备注 |
| 保障设备 | `ac_status`, `ac_note` | `normal`/`abnormal`, TEXT | 空调运行状态 |
| | `ups_status`, `ups_note` | `normal`/`abnormal`, TEXT | UPS 运行 |
| | `fire_status`, `fire_note` | `normal`/`abnormal`, TEXT | 消防系统运行情况 |
| | `pdu_status`, `pdu_note` | `normal`/`abnormal`, TEXT | 配电箱状态 |
| | `monitor_status`, `monitor_note` | `normal`/`abnormal`, TEXT | 监控系统运行情况 |
| 服务器 | `server_status`, `server_status_note` | `normal`/`abnormal`, TEXT | 设备运行状态 |
| | `server_clean`, `server_clean_note` | `clean`/`dirty`, TEXT | 设备清洁 |
| | `server_alarm`, `server_alarm_note` | `none`/`yes`, TEXT | 设备告警信息 |
| 存储设备 | `storage_status`, `storage_status_note` | `normal`/`abnormal`, TEXT | 设备运行状态 |
| | `storage_clean`, `storage_clean_note` | `clean`/`dirty`, TEXT | 设备清洁 |
| | `storage_alarm`, `storage_alarm_note` | `none`/`yes`, TEXT | 设备告警信息 |
| 网络与安全 | `network_status`, `network_status_note` | `normal`/`abnormal`, TEXT | 设备运行状态 |
| | `network_clean`, `network_clean_note` | `clean`/`dirty`, TEXT | 设备清洁 |
| | `network_alarm`, `network_alarm_note` | `none`/`yes`, TEXT | 设备告警信息 |
| 事件与审计 | `important_events` | TEXT | 重要事件记载 |
| | `duty_officer` | TEXT NOT NULL | 值班人员签名 |
| | `abnormal_count` | INTEGER NOT NULL DEFAULT 0 | 自动统计的异常项总数（0~16） |
| | `created_by`, `updated_by` | INTEGER FK → `users.id` | 真实创建人 / 最后编辑人 |
| | `created_at`, `updated_at` | TEXT NOT NULL | 创建 / 更新时间 |

### 3.4 `inspection_photos`（现场照片表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | 照片 ID |
| `log_id` | INTEGER | NOT NULL FK → `inspection_logs.id` CASCADE | 所属日志 |
| `file_path` | TEXT | NOT NULL | 原图相对路径（`YYYY/MM/<uuid>.<ext>`） |
| `thumb_path` | TEXT | NOT NULL | 缩略图相对路径（`YYYY/MM/<uuid>_thumb.jpg`） |
| `original_name` | TEXT | NOT NULL | 原始文件名 |
| `mime_type` | TEXT | NOT NULL | MIME 类型（`image/jpeg`/`image/png`/`image/webp`） |
| `file_size` | INTEGER | NOT NULL | 原图字节数 |
| `width`, `height` | INTEGER | NOT NULL | 原图宽高像素 |
| `caption` | TEXT | NOT NULL DEFAULT '' | 图片说明 |
| `sort_order` | INTEGER | NOT NULL DEFAULT 0 | 排序号 |
| `uploaded_by` | INTEGER | NOT NULL FK → `users.id` | 上传人 |
| `created_at` | TEXT | NOT NULL | 上传时间 |

---

## 4. REST API 契约规范

基础前缀：`/api`，统一返回 JSON（除二进制图片流与 CSV 下载外）。错误格式统一遵循 FastAPI 标准 `{ "detail": "人类可读错误说明" }`。

### 4.1 健康检查与认证接口

| 方法 | 路径 | 鉴权 | 请求体 / 参数 | 成功响应 |
|---|---|---|---|---|
| `GET` | `/api/health` | 无 | - | `200 { "status": "ok", "version": "1.0.0" }` |
| `POST` | `/api/auth/login` | 无（限流） | `{ username, password, remember_me: bool }` | `200 { user }` + Set-Cookie `jf_session` |
| `POST` | `/api/auth/logout` | 登录 | - | `200 { "ok": true }` + Clear-Cookie |
| `GET` | `/api/auth/me` | 登录 | - | `200 { user }` |
| `PUT` | `/api/auth/password` | 登录 | `{ current_password, new_password }` | `200 { user }` |

### 4.2 人员管理接口（仅 `admin`）

| 方法 | 路径 | 请求体 | 成功响应 | 约束 |
|---|---|---|---|---|
| `GET` | `/api/users` | - | `200 { items: UserOut[], total }` | 按创建时间排序 |
| `POST` | `/api/users` | `{ username, display_name, password, role }` | `201 UserOut` | 用户名不可重复；密码 ≥ 6 位 |
| `PATCH` | `/api/users/{id}` | `{ display_name?, role?, is_active? }` | `200 UserOut` | 禁止停用自己或降级唯一活跃管理员；停用同时清理其会话 |
| `POST` | `/api/users/{id}/reset-password` | `{ new_password }` | `200 { "ok": true }` | 重置密码并清理目标用户所有活跃会话 |

### 4.3 巡检日志接口

| 方法 | 路径 | 权限 | 请求参数 / 请求体 | 成功响应 |
|---|---|---|---|---|
| `GET` | `/api/logs` | 登录 | `month=YYYY-MM`, `date=YYYY-MM-DD`, `status=all\|normal\|abnormal`, `q`, `page=1`, `page_size=20` | `200 { items: LogSummary[], total, page, page_size, summary }` |
| `GET` | `/api/logs/check-date` | 登录 | `date=YYYY-MM-DD` | `200 { date, count, logs: [...] }` |
| `GET` | `/api/logs/export.csv` | 登录 | `month`, `status`, `q` | `200 text/csv; charset=utf-8`（含 UTF-8 BOM） |
| `POST` | `/api/logs` | 登录 | `LogCreatePayload` | `201 LogDetail` |
| `GET` | `/api/logs/{id}` | 登录 | - | `200 LogDetail`（含 `photos[]`, `can_edit`, `can_delete`） |
| `PUT` | `/api/logs/{id}` | 创建人或管理员 | `LogUpdatePayload` | `200 LogDetail` |
| `DELETE` | `/api/logs/{id}` | 创建人或管理员 | - | `200 { "ok": true }`（同步清理磁盘照片文件） |

`LogSummary` 额外返回：
- `photo_count`: 照片数量
- `preview_photos`: 最多前 3 张照片的 `{ id, thumb_url, caption }`（用于手账条目卡片缩略图速览）
- `abnormal_items`: 异常项中文名称列表（便于手账条目直接标示异常点）
- `author_username`, `author_name`, `can_edit`, `can_delete`

### 4.4 现场照片接口

| 方法 | 路径 | 权限 | 请求体 | 成功响应 |
|---|---|---|---|---|
| `POST` | `/api/logs/{id}/photos` | 日志创建人或管理员 | `multipart/form-data` (`files`, 可选 `captions`) | `201 { photos: PhotoOut[] }` |
| `PATCH` | `/api/photos/{photo_id}` | 日志创建人或管理员 | `{ caption }` | `200 PhotoOut` |
| `DELETE` | `/api/photos/{photo_id}` | 日志创建人或管理员 | - | `200 { "ok": true }` |
| `GET` | `/api/photos/{photo_id}/file` | 登录 | - | `200 image/*` 原图流 |
| `GET` | `/api/photos/{photo_id}/thumb` | 登录 | - | `200 image/jpeg` 缩略图流 |

---

## 5. UI/UX 与 Web Admin HIG 合规契约

1. **视觉与令牌**：严格引入 `hig-tokens.css` → `hig-base.css` → `hig-components.css`；`frontend/` 内**零硬编码十六进制/RGB 颜色**，全部消费 `--hig-*` 语义令牌；支持亮/暗模式平滑切换。
2. **双形态主视图（手账条目优先 + 表格切换）**：
   - 默认以**随日期演进的手账条目列表**展示（按日期清晰标注、异常高亮、温湿度与电表指标采用 `.hig-tabular-nums`、照片缩略图直接可见，点击整条打开详情）。
   - 桌面端同步支持切换至 **HIG 固定列宽数据表（`table-layout: fixed`）**，底部采用 **Option A 平衡分页**（左 `共 N 条记录` + `116px` `.hig-page-size-select`，右 `32px` 页码按钮且 `>7` 页自动 `···` 折叠）。
3. **按钮与对话框规范**：
   - 全部按钮文案采用明确**动词 + 宾语**（如 `保存日志`、`新增巡检`、`确认删除`、`创建账号`、`修改密码`），杜绝模糊词（`确定`/`提交`/`OK`）。
   - 普通表单/弹窗底部**左对齐** `[Primary] [Secondary]`；破坏性确认弹窗严格遵守 **Plan B**（`data-variant="alert-destructive"`，左对齐 `[取消] [确认删除]` 且初始焦点落于 `[取消]`）。
4. **防抖动与无障碍**：
   - 表单字段采用顶部标签 + `20px` `.hig-field-msg` 零 CLS 校验槽位。
   - 弹窗/抽屉/灯箱绝不向 `html`/`body` 写入 `overflow: hidden`，采用 `overscroll-behavior: contain` + 事件级背景滚动拦截 + `Tab` 焦点陷阱。
   - 单槽位 Toast 原位更新（`data-updating`），纯 UI 切换（亮暗主题、视图切换、侧栏折叠）不触发 Toast。
5. **A4 纸质版打印还原**：详情页提供「打印纸质版」，通过 `@media print` 隐藏导航壳层，完整输出与纸质《机房日志》一致的 A4 表格与附图。
