# 机房巡检手账（JF Inspection Logbook）

面向机房运维团队的**移动端优先在线巡检手账系统**，严格遵循 **Web Admin HIG** 设计规范。支持手机现场拍照（自动压缩 + 可选时间签名水印）、随日期演进的手账卡片与月度打卡日历、异常闭环跟踪、温湿度与电表趋势图、单篇及整月 A4 纸质《机房日志》打印归档、月度 CSV 导出与账号权限保护。

## 核心特性（v1.3.0）

- **企业级安全与防误操作加固**：全站 HTTP 安全响应头（CSP / `nosniff` / `DENY`）、同源 CSRF 校验、有界双桶防爆破限流、Pillow 防解压炸弹与线程池异步传图、CSV 防公式注入、默认关闭生产 OpenAPI 公开页、宿主机 `0700/0600` 权限与 `systemd` 沙箱。

- **多机房位置下拉与后台管理**：管理员可在「机房管理」随时新增、改名、排序或停用多个机房（默认初始化「默认机房」）；值班员在手机端下拉快速选择机房并自动记忆上次选择，自动联动对应机房的同日防重提示、上次抄表读数参考、打卡日历、趋势图与照片水印。
- **完整还原《机房日志》表单**：覆盖抬头（机房位置/日期/自动星期/天气/室外温度/班次）、五大检查模块（16 项状态 + 温湿度/电压/电流/电表抄表 + 每行独立备注）、重要事件记载与值班人员签名；新建时自动显示**上次抄表读数参考**。
- **月度打卡日历 & 温湿度/电表趋势图**：日历一眼区分正常、待闭环异常、已闭环与漏检日期（点漏检日可一键补录）；趋势图展示机房温湿度曲线与电表日增量。
- **异常引导备注与闭环管理**：勾选异常项自动高亮引导填写故障备注；含异常日志进入「待闭环」态，交接班人员可补充处理说明并标记「已闭环」。
- **手机端拍照、水印与分张进度上传**：支持「现场拍照（后置摄像头）」与「相册多选」，Canvas 自动压缩并可选叠加「日期时间 + 值班人」水印；保存时逐张上传显示实时进度，弱网失败支持单张重试；接入 Hash 路由完美兼容手机手势左滑返回。
- **单篇 & 整月批量 A4 打印**：支持单篇 A4 还原打印与整月按日期正序批量分页打印，方便装订纸质台账。
- **账号鉴权与 `systemd` 常驻守护**：关闭公开注册，管理员统一维护值班账号；`HttpOnly` 长效会话 + 图片接口全链路鉴权 + 登录防爆破限流；内置 `systemd` 服务单元实现开机自启。

## 快速启动与常驻部署

### 方式一：`systemd` 常驻服务（推荐生产使用）

```bash
cp deploy/jf-logbook.service /etc/systemd/system/jf-logbook.service
systemctl daemon-reload
systemctl enable --now jf-logbook.service
systemctl status jf-logbook.service
```

### 方式二：前台运行

```bash
chmod +x run.sh
./run.sh
```

### 初始管理员账号

首次启动数据库为空时自动初始化：
- **账号**：`admin`
- **默认密码**：`Admin@123456`（登录后系统将顶部横幅提示及时修改，也可通过环境变量 `JF_ADMIN_PASSWORD` 指定）

## 常用环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `JF_HOST` | `0.0.0.0` | 监听地址 |
| `JF_PORT` | `8080` | 监听端口 |
| `JF_DATA_DIR` | `./data` | SQLite 数据库与上传照片持久化目录 |
| `JF_ADMIN_PASSWORD` | `Admin@123456` | 首次初始化管理员密码 |
| `JF_COOKIE_SECURE` | `0` | 若部署于 HTTPS 反向代理后，设为 `1` |
| `JF_ENABLE_DOCS` | `0` | 设为 `1` 时启用 `/docs`、`/redoc`、`/openapi.json`（生产默认关闭） |

## 备份与验证

- 全部持久化数据位于 `data/` 目录（`data/jf_logbook.db` 与 `data/uploads/`），建议使用 `sqlite3 data/jf_logbook.db ".backup 'backup.db'"` 热备并打包 `data/uploads/`。
- 架构与 API 契约文档：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 自动化接口测试：`.venv/bin/pytest -v`
- Web Admin HIG 静态合规校验：`python3 /root/.gemini/config/plugins/web-admin-hig/scripts/verify_hig.py --target frontend`
