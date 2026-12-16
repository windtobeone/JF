---
name: web-admin-hig
description: >-
  Enforce the Web Admin HIG standard (Apple minimal high-translucency, calm sky blue
  #2B7DE9, modern comfortable 36px controls, left-aligned layout with Plan B destructive
  dialogs, anti-jitter tables/pagination/forms, and single-slot Toast) across any web
  management platform project. Activate whenever building or auditing admin UI pages,
  components, or CSS.
---

# Web Admin HIG Standard Execution Skill

## 1. Locate Plugin / Repository Assets
Resolve `<HIG_ROOT>` in priority order:
1. The directory containing this `SKILL.md` two levels up (when loaded from `~/.gemini/config/plugins/web-admin-hig/skills/web-admin-hig/SKILL.md`, `<HIG_ROOT>` is `~/.gemini/config/plugins/web-admin-hig`).
2. Or `.agents/skills/web-admin-hig/` / local cloned `hig` repository if project-mounted.

Key references inside `<HIG_ROOT>`:
* Detailed rules: `docs/ARCHITECTURE.md` and `docs/01-design-principles.md` through `docs/06-framework-adapters.md`
* Tokens & CSS: `tokens/hig-tokens.css`, `tokens/hig-tailwind.preset.js`, `styles/hig-base.css`, `styles/hig-components.css`
* Templates: `templates/list-page.html`, `templates/form-page.html`
* Reference showcase: `showcase/index.html` & `showcase/showcase.js`
* Audit CLI & Checklist: `scripts/verify_hig.py`, `governance/PR-CHECKLIST.md`

---

## 2. Mandatory Implementation Workflow

1. **Mount the CSS Foundation First (Do Not Re-invent Tokens)**
   * Plain HTML / JS / Framework-agnostic projects: import `hig-tokens.css` -> `hig-base.css` -> `hig-components.css`.
   * Tailwind projects: attach `tokens/hig-tailwind.preset.js` and import `hig-tokens.css` + `hig-base.css`.
   * Ant Design / Element Plus projects: read `docs/06-framework-adapters.md` and apply the mandatory overrides (`#2B7DE9`, `36px`, `table-layout: fixed`, Option A pagination, left-aligned footers, disable root `body` `overflow: hidden`).

2. **Follow the Non-Negotiable HIG Contracts**
   * **Colors & Surfaces**: Zero hardcoded `#hex` / `rgb()` / `rgba()`. Use `--hig-bg-canvas` (`#F5F5F7`), `--hig-bg-surface` (`#FFFFFF`), `--hig-bg-subtle`, and `--hig-accent` (`#2B7DE9` / Dark `#66AEFF` text). No bordered white cards inside white cards.
   * **Typography**: Western-first system font stack (`SF Pro Text` / `Segoe UI` before `PingFang SC` / `Microsoft YaHei`) — zero external webfont flicker. Use `.hig-tabular-nums` on all numeric/money/ID columns.
   * **Controls**: `sm: 30px` / `md: 36px` / `lg: 42px`, button `font-weight: 600`. Use custom `.hig-checkbox`, `.hig-radio`, `.hig-switch`, `.hig-select` (`--hig-select-chevron`).
   * **Alignment & Plan B**: Form/toolbar/normal dialog footers are **left-aligned** `[Primary] [Secondary/Cancel]`, max 1 `Primary` per visual group, button copy MUST be `Verb + Object` (never `确定/提交/OK`). **Plan B exception**: `alert-destructive` dialogs keep left alignment `[Cancel] [Confirm Delete(red)]` with initial focus on `[Cancel]`.
   * **Anti-Jitter Tables & Option A Pagination**: Dynamic tables MUST use `table-layout: fixed` with fixed auxiliary widths + 1 flexible ellipsis column; max 2 inline actions + viewport-pinned floating `···` menu; bottom pagination uses Option A (left `共 N 条` + fixed `116px` `.hig-page-size-select`, right `32px` page buttons with `>7` page `···` ellipsis).
   * **Zero-CLS Forms**: Top-aligned labels + fixed `20px` `.hig-field-msg` slot (in-place Hint/Error swap).
   * **Modals, Drawers, Scroll Lock & Feedback**: Preserve `position: sticky` sidebar/header by NEVER toggling `overflow: hidden` on `html/body`; use `overscroll-behavior: contain` + event-based scroll guard + `Tab` focus trap. Toast is strictly single-slot in-place (max 1 visible; no Toast on pure UI toggles like dark mode/tabs/sidebar). Collapsed `64px` sidebar items split `.hig-nav-icon` + `.hig-nav-text` + `[data-tooltip]`.

3. **Verify Before Delivery (Mandatory Gate)**
   Run the cross-project audit on the modified UI directory and check `governance/PR-CHECKLIST.md`:
   ```powershell
   python "<HIG_ROOT>/scripts/verify_hig.py" --target "<target_ui_dir>"
   ```
   Fix every reported error until exit code is `0`.
