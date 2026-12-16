<!-- web-admin-hig:start -->
## Web Admin HIG Standard (Auto-Injected)

Assets copied to `./hig/` (`hig/tokens/hig-tokens.css`, `hig/styles/hig-base.css`, `hig/styles/hig-components.css`).
Before completing any admin UI task, run: `python "/root/webskills/scripts/verify_hig.py" --target .`

# AI 编码约束规则（可直接引入业务项目的 AGENTS.md / .cursorrules）

在编写本管理平台的任何 UI 页面、组件或样式时，**MUST** 严格遵守以下 HIG 工程规范，禁止自由发挥：

1. **Token 铁律**：严禁使用裸色值（`#hex`、`rgb()`、`rgba()`）和随意像素值。所有颜色、间距、圆角、阴影、动效必须使用 `tokens/hig-tokens.css` 中的 `--hig-*` CSS 变量（或 `hig-tailwind.preset.js` 中的语义类）。
2. **现代舒适型尺寸**：默认控件（Button / Input / Select）高度为 `36px`（`sm: 30px`, `lg: 42px`），按钮字重 `600`，Card 圆角 `12px`，控件与内嵌区块圆角 `8px`，弹窗圆角 `16px`。可折叠 Sidebar 菜单项必须拆分 `.hig-nav-icon` + `.hig-nav-text` + `[data-tooltip]`（及 `aria-label`），折叠 `64px` 时纯 CSS 隐藏文本并居中显示图标。
3. **三层表面与极简高通透**：底色用 `--hig-bg-canvas`，卡片/表格用 `--hig-bg-surface`，禁止白卡套白卡（内嵌分组用 `--hig-bg-subtle`）。`.hig-glass` 毛玻璃只允许用于顶部吸顶导航栏与底部悬浮批量操作条。
4. **左对齐与主按钮唯一性**：
   - 表单、工具栏、普通 Modal/Drawer 底部按钮必须**左对齐**，顺序为 `[主操作] [次要/取消]`。
   - 同一视觉区域最多只允许 1 个 `Primary` 实心按钮。
   - 按钮文案必须为“动词+宾语”（如“保存配置”“创建用户”），严禁使用“确定”“提交”“OK”。
5. **高危确认特例（方案 B）**：删除等不可逆确认弹窗（`alert(420px)`）底部按钮左对齐且顺序为 **`[取消] [确认删除]`**，打开时默认焦点必须锁定在 `[取消]`，禁止按回车直接触发删除。
6. **表格秩序、分页与零抖动**：动态表格必须启用 `table-layout: fixed` 并固定辅助列宽、主名称列单行省略，切换 Tab/筛选列宽不得抖动；禁止竖向网格线；每行直出操作按钮最多 2 个，第 3 个起放入 `...` 菜单且必须视口定位防末行裁剪；数字/金额列右对齐 + `.hig-tabular-nums`；底部分页统一选项 A（左 `共 N 条` + 固定 `116px` 每页条数选择器，右 `min-width: 32px` 页码且超 7 页启用 `...` 折叠）。
7. **承载体与微控件**：字段 `<= 5` 用 Modal（`420/480/640/800px`）；保留列表上下文且字段 `<= 10` 用右侧 Drawer（`400/560/760px`）；多 Tab 或复杂配置必须用独立路由页。Modal/Drawer 打开时必须用 `overscroll-behavior: contain` + 事件拦截锁背景滚动（禁止改 `html/body` 的 `overflow: hidden` 以防顶栏抖动和破坏 sticky 侧边栏）并加 Tab 焦点陷阱；严禁 Modal 套 Modal 或 Drawer 套 Drawer。复选框/单选/开关/下拉必须使用 `.hig-checkbox`、`.hig-radio`、`.hig-switch`、`.hig-select`，禁止留用 Windows 原生丑控件。
8. **反馈、Tooltip 与零抖动校验**：表单采用顶部 Label，控件下方固定预留 `20px` `.hig-field-msg` 消息槽位（Hint 与 Error 原地替换，禁止报错撑高页面）；遵循 `onBlur` 首次校验 + `onChange` 实时消错；Toast 全局同一时间最多只允许 **1 条**（原地更新内容并重置计时，不重播下落动画），纯 UI 切换严禁弹 Toast；纯图标按钮和折叠 Sidebar 项必须配 `[data-tooltip]`。
9. **底座复用与交付前自检闭环**：新建页面前必须先引入 `hig-tokens.css`、`hig-base.css`、`hig-components.css`（或 `hig-tailwind.preset.js`），直接参照 `templates/` 标准页面骨架与 `showcase/index.html` 实现，禁止另起炉灶重写基础控件样式。代码完成后 **MUST** 运行 `python <hig>/scripts/verify_hig.py --target <项目前端源码目录>` 并对照 `PR-CHECKLIST.md` 自检至 0 错误后再交付。
<!-- web-admin-hig:end -->
