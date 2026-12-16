# 机房巡检手账（JF Inspection Logbook）

面向机房运维团队的**移动端优先在线巡检手账系统**，严格遵循 **Web Admin HIG** 设计规范。支持手机现场拍照/相册多选录入、随日期演进的手账条目浏览、A4 纸质《机房日志》还原打印、月度 CSV 归档与账号权限保护。

## 核心特性

- **完整还原《机房日志》表单**：覆盖抬头（日期/自动星期/天气/室外温度/班次）、五大检查模块（机房环境、保障设备、服务器、存储设备、网络与安全，共 16 项状态 + 温湿度/电压/电流/电表抄表 + 每行独立备注）、重要事件记载与值班人员签名。
- **手机端拍照与弱网优化**：支持「现场拍照（后置摄像头）」与「相册多选」，前端 Canvas 自动压缩至长边 1920px，服务端 Pillow 校验真伪、自动校正 EXIF 旋转并生成 480px 缩略图；内置本地草稿自动暂存防切屏丢失。
- **一日记录柔性策略**：正常默认一日 1 条，同日重复录入自动提示已有条目；特殊情况支持切换班次（早班/晚班/复检/故障排查）一日多条记录。
- **账号鉴权与安全防护**：关闭公开注册，管理员统一维护值班账号；自动代入登录账号姓名为值班人签名并留痕真实提交人；`HttpOnly` Cookie 持久会话 + 图片接口全链路鉴权 + 登录防爆破限流。
- **Web Admin HIG 合规体验**：Apple 极简高透风、冷静天空蓝 `#2B7DE9`、亮/暗主题自适应、零抖动表格/表单/Option A 分页、Plan B 破坏性确认弹窗、单槽位 Toast 与 `@media print` A4 纸质表还原。

## 快速启动

```bash
# 1. 创建虚拟环境并安装依赖（首次）
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 2. 启动服务（默认监听 0.0.0.0:8080，同局域网手机可直接用服务器 IP 访问）
chmod +x run.sh
./run.sh
```

### 初始管理员账号

首次启动数据库为空时自动初始化：
- **账号**：`admin`
- **默认密码**：`Admin@123456`（登录后系统将顶部横幅提示及时修改，也可通过环境变量 `JF_ADMIN_PASSWORD` 指定）

### 常用环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `JF_HOST` | `0.0.0.0` | 监听地址 |
| `JF_PORT` | `8080` | 监听端口 |
| `JF_DATA_DIR` | `./data` | SQLite 数据库与上传照片持久化目录 |
| `JF_ADMIN_PASSWORD` | `Admin@123456` | 首次初始化管理员密码 |
| `JF_COOKIE_SECURE` | `0` | 若部署于 HTTPS 反向代理后，设为 `1` |

## 备份与迁移

全部持久化数据位于 `data/` 目录（`data/jf_logbook.db` 与 `data/uploads/`），定期打包备份 `data/` 即可完成全量备份。

## 开发架构与测试

- 架构与 API 契约文档：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 自动化接口测试：`.venv/bin/pytest -v`
- Web Admin HIG 静态合规校验：`python3 /root/.gemini/config/plugins/web-admin-hig/scripts/verify_hig.py --target frontend`
