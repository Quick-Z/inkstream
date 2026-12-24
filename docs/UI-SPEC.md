# 墨川 UI 统一规范

> 新加页面、弹窗、菜单、提示前先看这一页；不在这里的写法，先补规范再写代码。

## 1. 设计变量（全部页面与工具栏弹窗共用 `ui.css`，深色值在 `dark.css`）

| 变量 | 浅色 | 用途 |
|---|---|---|
| `--shell-ink` / `--shell-meta` | #202938 / #626e7f | 主要操作、选中文字 / 次级信息。深色下为 #e3e2de / #b7bec8 |
| `--link-ink` | `var(--shell-meta)` | 导航及辅助操作，悬停和键盘聚焦时使用 `--shell-ink`，行内链接保留下划线 |
| `--selected-bg` / `--selected-line` | 按外壳前景色和表面色混合 | 卡片和列表选中态。分段选项使用 `--segment-active` 和轻阴影 |
| `--ink` / `--sub` | `--shell-ink` / `--shell-meta` | 界面正文和次要说明。写作纸面保留原排版颜色 |
| `--meta` | `--shell-meta` | 日期、计数、平台说明和按钮禁用原因 |
| `--faint` | #8b95a3 | 占位符、禁用态和装饰 |
| `--warn-ink` / `--danger-ink` / `--ok-ink` / `--info-ink` | #8a5d0f / #b03b3b / #0f7b6c / #2265a8 | 提醒、失败、完成、进度等状态文字。`--info-ink` 也用于热力图最高档 |
| `--warn` / `--danger` / `--ok` / `--accent` | — | 语义色**底色、描边、圆点**，不当字色 |
| `--warn-bg` / `--danger-bg` / `--ok-bg` / `--info-bg` | 浅色薄底 | 提示条、软按钮底 |
| `--warn-line` / `--danger-line` | — | 提示条描边 |
| `--surface(-2/-3)` / `--tint-1..3` | 白 / 3.5%–8% 墨 | 外壳表面、悬停 / 选中薄层 |
| `--primary-bg` / `--primary-fg` | 墨 / 白 | 主按钮（深色下反过来） |
| `--focus-ring` / `--focus-offset` | 2px solid accent / 2px | 所有可聚焦元素的 `:focus-visible` |
| `--r-xs` 4 · `--r-sm` 6 · `--control-radius` 8 · `--r-md` 10 · `--r-menu` 10 · `--r-lg` 14 · `--r-xl` 16 · `--r-pill` 999 | | 圆角只用这几档 |
| `--shadow-btn` / `--shadow-card` / `--shadow-menu` / `--shadow-pop` | | 按钮 / 卡片 / 菜单浮层 / 弹窗 |
| `--fs-xs` 11 · `--fs-sm` 12 · `--fs-base` 13 · `--fs-md` 14 · `--fs-lg` 16 · `--fs-xl` 20 | | 字号阶梯，中文最小 11px |

外壳以墨灰色标示导航和选择。选中日期、素材、文稿和设置卡片共用选中底色与描边。蓝色用于焦点、编辑选区、拖放定位、进度及数据。琥珀色表示待处理或截断提醒，红色表示失败或阻塞，绿色表示完成。插画、平台图标、排版主题和预览保留自身配色。

## 2. 基础组件（app.css）

- 按钮：`.btn`（次要，白底描边）· `.btn.primary`（每个视图最多一个，墨色实心只用在这里）· `.btn.tiny`（行内）· `.btn.danger`（页面上的危险触发：浅红底 + `--danger-ink`）· `.btn.danger.solid`（只用于弹窗里不可撤销的最终确认）· `.icon-btn`。
  禁用：`--tint-2` 底 + `--faint` 字 + 无投影 + `not-allowed`，不再用 opacity。
- 弹窗：`.modal-mask > .modal.size-s|m|l|xl`（440 / 640 / 940 / 1040）→ `.modal-head`（19px 宋体 h2 + 可选说明 p，右上角 SVG ×）· `.modal-body` · `.modal-foot`（左：说明或批量危险操作，可空；右：`.modal-actions`，`margin-left:auto`，次要在左、主要在最右）。
- 分段用 `.seg`（灰轨白块），选中用 `.active` 或 `[aria-pressed="true"]` / `[aria-checked="true"]`。开启的开关用 `--shell-ink` 作轨道色，滑块和勾用 `--on-ink`。
- 常规按钮和表单使用 `--control-h`（34px）与 `--control-radius`（8px）。输入框使用 `.input` / `.input-lg`，`type=search` 隐藏系统清除按钮。复选框、单选和滑块在 `ui.css` 统一绘制，强制高对比度模式遵循系统设置。
- 下拉、日期时间、时间和颜色选择使用 `mountFields(root)`。页面由 `a11y.js` 初始化，弹窗由 `openModal` 在设置焦点前初始化。后插入的控件在渲染完成时调用 `mountFields`。表单仍使用原字段读写值和校验，通过 `fieldTrigger(field)` 将焦点还给可见按钮。可手填的平台使用 `suggestValues`。
- 平台账号、页面采集按钮、自动发布和开头结尾使用 `.platform-grid`。图标为 32px，和名称、说明及右侧操作垂直居中。图片引用格式和界面主题使用 `.option-card`，说明和示例可换行。
- 标签：`.tag`（灰底小签）· `.tag-solid`（墨色实心，只给「默认」这类状态）· `.eyebrow`（分组小标题）· `.list-head`（侧栏 / 列表头）。
- 素材列表和首页「最近使用」共用创作入口的三张插画。蓝色纸笔表示长文或文字帖，绿色相片表示图文或图片帖，橙色场记板表示视频。类型名称可悬停查看，也供读屏使用。整行底色留给悬停和选中状态。「最近使用」保留「本地」和「素材库」来源标签，有封面时在标题下显示类型插画，无封面时用插画占据缩略图位置，每行只显示一次。
- 菜单使用 `.menu` 和 `.menu-item`（32px / 14px，悬停 `--tint-2`）。当前项用 `--selected-bg` 底色，右侧显示 14px 墨色 SVG 勾（`.menu-check`）。`.menu-item.danger` 默认墨色，悬停或键盘选中时用 `--danger-ink`。分隔线、分组名和快捷键使用 `.menu-sep`、`.menu-label` 和 `.menu-kbd`。
- Toast：`#toast.toast`（`.is-error` / `.is-success`，`.toast-close`，`.toast-action`）；撤销条和普通提示上下堆叠，不互相覆盖。
- 热区：高频小图标按钮视觉尺寸不变，用 `::after` 把可点区域扩到 28px。

## 3. 公共脚本

每个模块文件头都有完整的 JSDoc，用之前先读源码。

| 模块 | 接口 | 用途 |
|---|---|---|
| `app/appearance.js` | 在 `<head>` 末尾紧跟 `<link rel="stylesheet" href="dark.css" media="(prefers-color-scheme: dark)" blocking="render" />` 同步引入 | 界面主题默认跟随系统，仅在首页右上角及「设置 → 界面主题」提供 `#appearance-picker`。编辑纸面及平台预览保留自己的配色。 |
| `app/push-dialog.js` | `openModal({title,text,body,buttons,size,className,dirty,initialFocus,…})` → `Promise<id\|null>`；`openPushDialog` 保留为同义；`bindBackdropClose(mask, close, {guard, minOpenMs})`（mousedown 和 click 都落在遮罩上才关）；`confirmDiscard()`；`CLOSE_ICON_SVG`；`lockPageScroll()`；`modalOpen(except)`；`overlayOpen()` | 所有动态弹窗、遮罩关闭、放弃修改确认。注意推送面板 `#push-modal` 本身就是 `.modal-mask`：处理 ⌘Enter / ⌘S 时用 `modalOpen(els.pushModal)`，其余页面快捷键用 `modalOpen()` |
| `app/delete-undo.js` | `toast` / `pageToast(text, msOrOpts)`，opts = `{tone:'info'\|'success'\|'error', ms, action:{label,onClick}}`（时长按字数算，error ≥8 秒带 ×，有队列）；`showUndoToast`；`confirmDialog`（最终确认用 `.btn.danger.solid`） | 全站唯一的提示与删除确认 |
| `app/menu-keys.js` | `attachMenuKeys(menu, {itemSelector, onClose, returnFocus, focusFirst, loop})` → `detach()`；`menuItems(menu)` | 下拉菜单键盘：↑↓ / Home / End / Enter / Esc / Tab |
| `app/leave-guard.js` | `initLeaveGuards({isDirty, flush, saveNow, brandLink, prompt})`；`navigateAfterFlush(href, {isDirty, flush})` | 关页、切后台、点品牌前先存；有未存改动时询问 |
| `app/save-state.js` | `paintSaveState(el, state, text?, opts)`；`SAVE_STATE_TEXT`；`inferSaveState(text)` | 保存状态文字 + `data-state` + title，两个编辑器共用；窄屏圆点规则在 app.css |
| `app/sidebar-drawer.js` | `initSidebarDrawer({workspace, sidebar, toggle, breakpoint=1080})` | ≤1080 时侧栏变不透明抽屉：遮罩、Esc 关闭、焦点还给开关 |
| `app/keys.js` | `platformKey(text)`、`platformKeysIn(text)`、`keyFor(mac, win)`、`keyLabel(name)`、`isMac`、`isModKey(e)` | 快捷键记法（⌘ / Ctrl、Esc、Enter） |
| `app/block-labels.js` | `KIND_LABEL`、`kindLabel(kind)`、`kindAliases(kind)`、`BLOCK_ACTION_LABEL` | 块类型和块操作的统一叫法（分隔线、创建副本…） |
| `app/nav.js` | `openAppPage(path, {reuse, query, hash, opener})`；`appPageUrl(path, {query, hash})` | 墨川内部页面复用已开的同类标签，外链才新开 |
| `app/page-switch.js` | 自初始化 | 顶栏页面切换器按页面键加载 `app/home-art/<key>.svg`。首页用蓝色小屋，其余页面复用首页入口插画，右侧勾选标识当前页。 |
| `app/busy.js` | `runBusy(btn, busyLabel, fn, opts)`；`isBusy(btnOrKey)` | 按钮进行中状态（aria-busy、防连点） |
| `app/icons.js` | `ICON.close\|check\|more\|external\|backup\|restore\|cleanup\|article\|photo\|collect\|reset`、`icon(name, size)`、`mountIcons(root)`（`data-icon="close"`） | 线性图标：24 viewBox、描边 1.7、currentColor；关闭键一律用 SVG × |
| `app/paste-check.js` | `pasteIssue(raw)`、`checkPaste(raw)`、`keepUrlOnPaste(input, onChange)`、`setLiveNote(el, text, kind)`、`SUPPORTED_SITES_TEXT` 等文案常量 | 工具栏弹窗和素材库共用的链接校验与提示文案 |
| `shared/text.js` | `formatWhen(ts, {time})`、`formatClock(ts)`、`untitledLabel(kind)`、`titleOr(title, kind)`、`joinCjk(str)` | 时间、未命名兜底、中英文间距 |
| `shared/job.js` | `summarizeJob(job, opts)` → `{tone, short, long, counts, badge}`；`isUserStopped(p)`、`isWaitingShare(p)`、`platformOutcome(p)` | 推送结局：面板、悬浮按钮、角标、标签页标题、弹窗共用 |

## 4. 格式

- 时间：`今天 13:35` / `昨天 13:35` / `11 月 29 日` / `2025 年 11 月 29 日`。数字和中文之间加空格；界面不用相对时间、不用 ISO（诊断文本除外）。
- 计数：分数写 `n / m`；数量写 `n 张图`、`n 个视频`、`n 篇长文`、`n 条素材`；混合计数用「项」。
- 中英文、数字混排加空格。

## 5. 术语

| 概念 | 统一用 | 不再用 |
|---|---|---|
| 单篇 | 长文 / 图文；两者统称「文稿」 | 用「文稿」专指长文 |
| 没起标题 | 未命名文稿 / 未命名图文 / 未命名素材 | 未命名文章、未命名采集、未命名长文 |
| 采集 | 素材库（库）· 素材（单条，量词「条」）· 采集（动作） | 采集记录、这条采集、这条记录 |
| 回到起始页 | 首页 | 主页 |
| 主题 | 排版主题 | 公众号文章主题、主题配置 |
| 推送 | 推送到草稿箱 | 发布（只指平台自己的发布按钮） |
| 素材转稿 | 转成长文 / 转成图文 | 长文编辑器（作按钮名） |
| 块类型 | 正文、标题 1–4、无序列表、有序列表、待办、引用、代码块、提示框 | 文本、项目符号列表、待办事项 |
| 复制 | 复制 = 写剪贴板；创建副本 = 原地多一份 | 复制块 |
| 登录状态 | 没检测到登录 · 去登录 | 看起来没登录、可能没登录 |
| 用户中止 | 已停止 | 已取消 |
| 其他 | 原帖、删除 | 原贴、移除 |

## 6. 键盘

- 修饰键一律经 `platformKey()` 输出：Mac 写 ⌘⌥⇧，Windows 写 Ctrl / Alt / Shift；键名写 Esc、Enter。
- 两个编辑器共用：⌘S 保存、⌘Enter 推送、⌘\ 开关列表、⌘⌥/ 快捷键面板；按钮 title 里写出快捷键。
- Esc 优先级：输入框失焦 → 关最上层浮层 → 退出块选择 → 退出专注。
- 有弹窗时页面级快捷键不响应（`modalOpen()`）；平滑滚动遵守 `prefers-reduced-motion`。

## 7. 断点

三档：`1080px`（侧栏收成抽屉）· `820px`（单列）· `640px`（弹窗按钮堆叠）。工具栏弹窗固定 380px 宽。

工具栏弹窗的快捷入口共用一个面板，图标在上、文字在下。开发者版第一行是批量采集、运营、素材库，第二行是写长文、发图文、视频。商店版的四个入口排成一行。内容计划和推送记录保留在面板下方。

## 8. 工作台与页头

主页面使用通栏页头。左侧是墨川图标、品牌名、分隔线和页面切换器，右侧是本页操作及设置齿轮。桌面页头统一高 68px。首页、内容计划、推送记录共用最大宽度 1120px 的正文区。内容计划和推送记录通过页面菜单切换。从计划进入记录后，右上角可返回先前查看的日期或复盘，直接进入时可返回首页。运营和批量采集共用两栏布局，左侧配置规则和平台，右侧展示结果。开始和停止操作固定在顶栏，定时采集与后台采集开关放在进度条下方。820px 及以下切换配置和结果，素材库切换列表和详情。

批量采集按平台设置「每次 N 条」。手动或定时启动都从 0 计数，只统计成功入库的素材。首页和批量页共用单次进度，今日累计单列展示。采满后提供「再采一次」，没有开启平台时才禁用开始按钮。采集异常中断后，已入库的待同步素材继续处理，按钮显示「停止同步」。

采集结果的缩略图角标表示来源。标题下方的回执只占一行，按状态和原因合并平台图标，失败原因紧跟对应状态。超长内容用省略号截断，可点击或用键盘查看完整结果。右侧对齐采集时间与素材库文件夹，点击文件夹定位素材。平台名通过悬停提示与读屏名称提供，同一品牌的不同入口用小角标区分。标题栏用图标和数字筛选去向，素材入库与各平台成功存稿按当前状态列表分别计数。已发布、待确认、需补信息、失败和结果待核实不计入草稿数。旧记录只还原明确记载的成功平台。

运营页顶栏只保留一个任务按钮「开始」，旁边显示各平台合计的浏览、点赞和评论上限，运行中换成「停止」。左侧总配置和平台独立配置共用表单，浏览、点赞和评论分别开关、单独设上限。多个关键词时才显示匹配方式。输入错误留在配置区，运行错误留在结果区。同一篇可同时计入多个操作，「全部」只列一次。方案在本机保存，载入后由用户主动开始任务。顶栏常显保持浏览器开启的提示。总配置和平台独立配置都支持停留区间和工作时段。默认 24 小时内执行一轮，每天重复需主动开启。等待时展示下次执行时间和进度。 未配置 AI 时禁用评论开关，并提供「去配置 AI」入口。开启后可设置每日条数、评论语言、评论要求和反向提示词。自动评论在用户开启并启动任务后直接发表。

首页左侧在开发者版显示并排的批量采集、运营两张任务卡。两版均将素材库、长文、图文、视频列为四个同级入口。下方默认展示最近 5 篇文稿，素材另行切换。首次使用时用上手指南替代空列表。右侧是日历、推送待办和发布记录，日期随所选日程切换。无待办或无发布记录时收起对应卡片。820px 及以下把右栏压缩为日程和待办摘要，热力图保留在复盘页。

首页右上角只显示当前界面主题的图标和下拉箭头、设置齿轮。主题菜单与页面切换菜单共用 `.menu` 样式和键盘操作，浅色、深色、跟随系统各带图标，选中项用灰底和墨色勾标示。设置页保留三张主题预览卡片。

首页、弹窗和页面切换器共用 `app/entries.js`。切换菜单依次为首页、任务、四个内容入口、内容计划与推送记录，各组之间用分隔线。商店版移除整个任务组。编辑器右侧依次放「加入计划」、更多工具、推送和设置，选片与加图就近操作。设置分为界面与写作、平台与分发、扩展能力、本地与帮助。功能面板标题使用 14px、600 字重。主区域的空状态共用 104 × 90px 插画、14px 标题和 12px 提示，侧栏用小图或单行提示。预览纸面保持独立。

## 9. 素材整理与分发

- 素材库保留平台筛选和搜索，在列表头提供收藏、合集、使用情况筛选和多选。整理操作仅影响用户选中的素材，移出合集不删除素材。来源与关联文稿在详情中查看。
- 推送面板按平台提供「单独调整」。未修改的字段跟随原稿，修改过的字段可以恢复。预览、限制提示和实际推送使用同一份平台内容，包含设置中的开头结尾。数量、排序、文案编辑和预览均可在本地完成。
- AI 只在用户主动选择后生成建议，先看建议再决定是否采用。未配置、取消或请求失败时仍可手动编辑、保存和推送。没有单独的 AI 设置要求。
- 回执区分已发布、草稿、需要用户继续操作、结果待核实和明确失败。结果不明时先核对，避免重复投稿。`#history` 可查看待处理、已处理和全部回执，`#plan`、`#reviews` 共用内容计划页面。按本地日历显示近 16 周的实际发布记录，只统计手填复盘，数据留空与数值 0 分开显示。
