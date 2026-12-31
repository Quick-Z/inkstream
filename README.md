<p align="center">
  <img src="docs/readme/banner.png" width="100%" alt="墨川 inkstream — 浏览器里的内容创作与多平台分发工作台" />
</p>

<h1 align="center">墨川 inkstream</h1>

<p align="center">
  <strong>一篇文章，多个草稿箱。</strong><br />
  浏览器里的本地内容创作与分发工作台：采集素材、写长文、拆图文卡片、发视频，一次送到 19 个平台草稿箱。
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/cfiagbmajecaaojiainmeillihnnpddc"><img src="docs/readme/btn-chrome.svg" height="42" alt="安装到 Chrome" /></a>&nbsp;
  <a href="https://microsoftedge.microsoft.com/addons/detail/gddhcfcknflndmkjbmnkmaodmoeaacnl"><img src="docs/readme/btn-edge.svg" height="42" alt="安装到 Edge" /></a>&nbsp;
  <a href="https://github.com/Quick-Z/inkstream/releases/latest"><img src="docs/readme/btn-dev.svg" height="42" alt="下载开发者版" /></a>
</p>

<p align="center">
  <a href="https://github.com/Quick-Z/inkstream/releases/latest"><img src="https://img.shields.io/github/v/release/Quick-Z/inkstream?style=flat-square&label=%E7%89%88%E6%9C%AC&color=1864dc" alt="最新版本" /></a>
  <img src="https://img.shields.io/badge/Chromium-116%2B-334155?style=flat-square" alt="Chromium 116+" />
  <img src="https://img.shields.io/badge/%E5%85%8D%E8%B4%B9%20%C2%B7%20%E5%85%8D%E6%B3%A8%E5%86%8C-%E6%9C%AC%E5%9C%B0%E4%BF%9D%E5%AD%98-0f7b6c?style=flat-square" alt="免费 免注册 本地保存" />
  <img src="https://img.shields.io/badge/%E9%BB%98%E8%AE%A4%E7%AD%96%E7%95%A5-%E5%8F%AA%E5%AD%98%E8%8D%89%E7%A8%BF-8a5d0f?style=flat-square" alt="默认只存草稿" />
</p>

<p align="center">
  <a href="#看看实际效果">界面预览</a> ·
  <a href="#支持哪些平台">支持平台</a> ·
  <a href="#快速开始">安装与上手</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#定时采集与运营">批量采集与运营</a> ·
  <a href="#让-agent-帮你采集">MCP Agent</a> ·
  <a href="#文档导航">文档导航</a>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>✍️ 一稿多用 · 19 平台草稿箱</strong><br />
      长文、图文、视频统一管理，可按平台微调标题、配文和选图；改动原稿自动同步，省去反复贴图与调格式，默认只存草稿不误发。
    </td>
    <td width="50%" valign="top">
      <strong>🃏 长文拆卡 · 多平台实时预览</strong><br />
      支持 Markdown、Word（<code>.docx</code>）与文件夹导入，多套排版主题一键切换；把长文拆成小红书图文卡片，8 平台字数与截断实时预览。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>🗂️ 本地素材库 · 灵感闭环</strong><br />
      17+ 平台单篇采集存本地，按合集归档、记录使用去向，多条素材一键合成长文；配套内容计划、推送待办与发布复盘。
    </td>
    <td width="50%" valign="top">
      <strong>🤖 可选 AI &amp; 开发者版自动化</strong><br />
      自带 API 实现润色、续写、起标题、翻译、生图、AI 封面与 AI 选题；开发者版另有 8 平台定时批量采集、关键词运营与 MCP Agent。
    </td>
  </tr>
</table>

<a id="看看实际效果"></a>

## 看看实际效果

以一篇海边游记为例，写完原稿，三种平台各发各的样子：

<p align="center">
  <img src="docs/screenshot.png" width="100%" alt="墨川长文编辑器里的一篇海边游记，选中文字可以润色或做成卡片" />
</p>

- **公众号发游记** — 保留《沿着海岸线，走到白色灯塔》，选套排版主题，实时预览公众号样式。
- **知乎讲路线** — 在「单独调整」里把标题换成《从旧码头到灯塔，沿途哪里值得停留？》，正文继续跟随原稿。
- **小红书做图文** — 点「拆成卡片」，封面写《海边散步，别错过这 3 站》，旧码头、松林、灯塔各占一页。

> **推送前发现出发时间写错了？** 改一次原稿，公众号和知乎的正文一起更新，两个标题各自保留；已生成的卡片和已推送的草稿不会跟着变。

<details>
<summary><strong>试试 1 分钟拆卡</strong> — 复制这段示例 Markdown，做出 1 张封面 + 3 张内页</summary>

点浏览器工具栏里的墨川，选「写长文」，标题填「海边散步，别错过这 3 站」，把下面的 Markdown 粘贴到正文：

```markdown
## 第一站，清晨的旧码头

早上七点半，第一班渡轮刚刚靠岸。买两个热包子，坐在石阶上看渔船卸货。

## 第二站，松林尽头的长椅

沿着防波堤往东走。听不见汽笛的时候，拐进松林，最里面那张长椅正对着海。

## 第三站，傍晚的白色灯塔

别急着走到塔下。回头看，整条海岸线都亮起了灯，刚好能认出早上坐过的石阶。
```

点「更多工具 → 拆成卡片」，每个二级标题（`##`）自动另起一页。换个底色、加上署名，点「新建图文（本地）」就能预览整组卡片。**不用登录平台，也不用配置 AI。**

*注：拆卡仅用于自己写的文稿，从素材库采集转入的长文不能导出卡片。*

</details>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/photo.jpg" width="100%" alt="图文编辑器里排好的四张明信片，右侧是小红书笔记预览" />
      <p><strong>图文排图 &amp; 8 平台实时预览</strong><br />支持跨素材选图、拖拽排序（首张为封面）与文生图 / 图生图；切换右侧平台预览即时检查字数、图片上限与截断位置，不改动原稿。</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/push.png" width="100%" alt="推送面板里勾选了微信公众号和稀土掘金，可以查看各平台的保存方式和标题长度" />
      <p><strong>多平台推送 &amp; 常用组合</strong><br />星标固定常用平台，长文、图文、视频分别保存「平台组合」；推送前逐项核对保存方式与标题字数，完成后查看各平台回执。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/collect.png" width="100%" alt="素材库里的四张海岸风景插画、配文和来源" />
      <p><strong>本地素材库 &amp; 多篇合成长文</strong><br />列表 / 图片网格双视图，按合集、星标和使用情况筛选；支持单条转稿，也可多选几条素材一键「合成长文」并保留原帖来源。</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/home.png" width="100%" alt="开发者版首页，右侧显示日程、推送待办和手动记录的发布数据" />
      <p><strong>工作台、内容计划与发布复盘</strong><br />一屏总览文稿、素材、日程提醒、推送待办与近 16 周手填发布热力图；支持浅色、深色与跟随系统主题。</p>
    </td>
  </tr>
</table>

<a id="支持哪些平台"></a>

## 支持哪些平台

| 能力 | 数量 | 支持平台 |
| :--- | :---: | :--- |
| **长文推送** | 12 | 微信公众号、稀土掘金、思否、CSDN、博客园、51CTO、知乎、头条号、什么值得买、小红书写长文、Reddit、观猹 |
| **图文推送** | 8 | 小红书、公众号贴图、掘金沸点、Instagram、X、Facebook、Reddit、观猹 |
| **视频推送** | 7 | 小红书、公众号视频、抖音、B 站、TikTok、Instagram Reels、YouTube |
| **单篇采集** | 17 + 2 | 公众号、小红书、抖音、快手、微博、知乎、B 站、今日头条、豆瓣、Instagram、X、Facebook、Reddit、TikTok、Threads、Pinterest、Bluesky<br />*开发者版另支持：飞书（知识库 / 云文档）、YouTube* |

> [!IMPORTANT]
> **默认只存草稿，或填好内容停在发布前。** 只有在「设置 → 自动发布」单独开启的平台才会尝试直接发布；视频始终由你手动确认发布（单文件最大 2 GB）。各平台最新实测记录见 [平台适配状态（STATUS.md）](STATUS.md)。

<a id="已知限制"></a>

<details>
<summary><strong>各平台注意事项与视频发布说明</strong>（无草稿箱平台、自动发布边界与视频界面）</summary>

- **自动发布边界**：长文和图文默认关闭自动发布。在「设置 → 自动发布」单独开启后，推送时可能直接公开；公众号需要扫码不支持自动发布；遇到必填分类、标签或声明需在平台页补齐。
- **无草稿箱平台**：**掘金沸点、Instagram、观猹**默认填好内容停在发布前，请保留标签页（刷新或关闭可能丢失已填内容，墨川本地仍保留原稿）。掘金沸点标题与正文合计最多 1000 字、最多 9 张图，自动发布开关与掘金长文相互独立。
- **Reddit**：需先填写目标社区；草稿仅保留文字，图片请在发布前手动补充。
- **视频发布**：单文件最大 2 GB，全部由你最终确认发布。推到 **B 站**时会上传视频、填写标题和简介并尝试存草稿，投稿前请在创作中心核对封面、创作声明、分区和标签；**公众号视频**和**抖音**请直接核对平台页面；**TikTok** 与 **Instagram Reels** 仍待实测。

<p align="center">
  <img src="docs/readme/video.png" width="90%" alt="视频编辑器里可以选择本地视频、填写标题和简介，保留一份本地草稿" />
</p>

</details>

<a id="快速开始"></a>

## 快速开始

两个版本均**完全免费**，支持 Chrome、Edge、Brave、Arc 等 **Chromium 116+** 浏览器。无需注册墨川账号，直接使用浏览器中已登录的平台账号。

### 商店版 vs 开发者版

| 特性 | 商店版（推荐日常写作） | 开发者版（完整功能） |
| :--- | :---: | :---: |
| **获取与更新** | Chrome / Edge 商店 · 自动更新 | GitHub Releases / 百度网盘 · 手动覆盖更新 |
| **长文 / 图文 / 视频编辑与拆卡** | ✅ | ✅ |
| **19 平台推送到草稿箱 &amp; 一稿多改** | ✅ | ✅ |
| **单篇采集 &amp; 本地素材库** | ✅（17 平台）<sup>*</sup> | ✅（19 平台，含飞书与 YouTube） |
| **内容计划、发布复盘 &amp; 可选 AI 工具** | ✅ | ✅ |
| **8 平台定时批量采集 &amp; AI 筛选同步** | — | ✅ |
| **关键词运营（浏览 / 点赞 / AI 评论）** | — | ✅ |
| **MCP Agent 连接 &amp; 整帖下载** | — | ✅ |

<sub><sup>*</sup> 单篇采集与本地素材库自 Chrome 商店版 <code>1.9.0</code>、Edge 商店版 <code>2.0.0</code> 起提供；各渠道进度详见 <a href="CHANGELOG.md">更新日志</a>。</sub>

> [!WARNING]
> **切换版本前请先[备份](#更新与备份)。** 商店版与开发者版的扩展 ID 不同，浏览器会视为两个独立扩展，数据不互通。请先导出 ZIP，导入新版并确认文稿、素材完整后再卸载旧版。

<a id="开发者版安装"></a>

### 安装方式

- **商店版**：前往 [Chrome 应用商店](https://chromewebstore.google.com/detail/cfiagbmajecaaojiainmeillihnnpddc) 或 [Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/gddhcfcknflndmkjbmnkmaodmoeaacnl) 一键安装，浏览器自动更新。
- **开发者版**：
  1. 在 [GitHub Releases](https://github.com/Quick-Z/inkstream/releases/latest) 的 **Assets** 下载 `inkstream-x.y.z.zip`，解压到一个**长期保留**的目录。
  2. 打开 `chrome://extensions` 或 `edge://extensions`，开启右上角「开发者模式」。
  3. 点击「加载已解压的扩展程序」，选中解压后包含 `manifest.json` 的 `inkstream` 文件夹，并将墨川固定到工具栏。

<details>
<summary><strong>备用网盘下载、SHA-256 校验与从源码安装</strong></summary>

GitHub 访问不便时，可使用[作者的百度网盘](https://pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA?pwd=lhsj)（提取码 `lhsj`）。请仅从 GitHub Releases 或该网盘下载，并核对对应 Release 公布的 SHA-256，校验不一致请勿安装：

```bash
# macOS
shasum -a 256 inkstream-x.y.z.zip
# Linux
sha256sum inkstream-x.y.z.zip
# Windows
certutil -hashfile inkstream-x.y.z.zip SHA256
```

也可以直接克隆本仓库，在扩展管理页加载仓库根目录；扩展本身无需安装依赖或构建。

</details>

### 3 步推第一篇草稿

1. **写稿或导入** — 点击工具栏里的墨川 →「写长文」，直接写作或导入 Word（`.docx`）、Markdown（`.md`）；文稿和配图在同一目录时可直接导入文件夹。
2. **勾选平台并按需微调** — 在同一浏览器登录目标平台（如公众号和知乎），回到墨川点「推送」并勾选；如需改标题、配文或选图，点平台旁的「单独调整」并保存。
3. **核对并存草稿** — 确认各平台显示「存草稿」，点击「保存 N 份草稿」；完成后查看回执，去各平台草稿箱核对排版。常发同一组平台时可点击「保存组合」（组合仅记住平台，不改变自动发布设置）。

<details>
<summary><strong>查看账号登录检测入口</strong></summary>

在「设置 → 平台账号」点「检测账号」，可一次性检查各平台的浏览器登录状态。

<p align="center">
  <img src="docs/platforms.png" width="90%" alt="设置中的平台账号页面" />
</p>

</details>

<a id="能做什么"></a>
<a id="更多用法"></a>
<a id="从收集素材到发布复盘"></a>

## 核心功能

### 收集与整理素材

<table>
  <tr>
    <td width="34%" align="center" valign="middle">
      <img src="docs/popup.png" width="260" alt="墨川工具栏弹窗，支持采集本页和粘贴链接" />
    </td>
    <td width="66%" valign="top">
      <ul>
        <li><strong>一键入库</strong> — 逛到好帖子点「采集本页」，或把链接粘进素材库；商店版默认保存可见文字和来源，需要图片或直连视频时每次勾选确认有权使用并按需授权。</li>
        <li><strong>页面悬浮转存</strong> — 可在设置中按平台开启（小红书、Instagram、X、Facebook、Reddit）；商店版仅存文字与来源，开发者版另支持下载整帖及飞书文档页右上角采集。</li>
        <li><strong>灵活归档与合成</strong> — 列表 / 图片网格双视图，支持星标、多合集分组与使用记录追踪；单条可「转成长文 / 图文」，多选几条可一键<strong>「合成长文」</strong>（带入文字与原帖链接，媒体留库）。</li>
        <li><strong>全局搜索</strong> — 按 <code>⌘K</code> / <code>Ctrl+K</code> 快速搜文稿、素材与入口（长文正文中保留 <code>⌘K</code> 插入链接，搜索请用 <code>⌘⇧K</code> / <code>Ctrl+Shift+K</code>）。</li>
      </ul>
      <p><sub>请遵守平台规则，仅采集与使用你有权使用的内容。</sub></p>
    </td>
  </tr>
</table>

### 一稿多用、内容计划与复盘

- **按平台单独调整**：长文可独立改 Markdown，图文可单独挑图排序（如小红书留 12 张、X 挑 4 张），视频可改标题简介；支持单字段「跟随原稿」或整平台「恢复原稿」。在「设置 → 开头结尾」可为各类型或单个平台配置固定首尾段落，推送前自动核算字数、X 加权计数与图片上限。*注：若原稿增删或重排图片，单独选过图的平台需重新核对保存。*
- **内容计划与推送待办**：在编辑器点「加入计划」或于「内容计划」关联素材，按本地时间安排提醒（仅提醒，不自动发稿）。首页汇总最近 60 条推送记录中需继续处理的平台；遇「结果待核实」时，普通重试会跳过，需确认平台未收到后再用「核实后重推」。
- **发布复盘与主题**：发布后点「记复盘」记录时间、链接及 24 小时 / 7 天数据，按平台或类型查看均值（留空为无数据，`0` 计入均值），首页展示近 16 周手填热力图。右上角可切换**浅色 / 深色 / 跟随系统**，长文纸面与平台预览保持原配色。

### 可选 AI 助手与选题

不配置 AI 也能使用全部本地写作与分发能力。需要时在「设置 → AI 配置」填入自己的 API Key 与模型（支持 OpenAI 兼容接口、Anthropic Messages 及自建服务；图片生成单独配置，支持 OpenAI Images API 及硅基流动、智谱预设）。

| 能力 | 适用场景与用法 | 发送给 AI 的数据范围 |
| :--- | :--- | :--- |
| **一稿多写** | 在「单独调整」生成平台改写建议，对照后点「采用建议」（也可仅复制提示词手动使用） | 提示词 + 当前平台稿可改写文字（图片、视频、来源留本地） |
| **润色与续写** | 选中段内文字点「提升写作」，或输入 `/` 选「AI 续写」，确认才写入 | 选中文字或光标前后文 |
| **起标题 / 短标题** | 按正文节选拟标题；超平台上限时推送前另拟短标题 | 正文节选或原标题 |
| **多语言翻译** | 选 Google 翻译或已配置 AI，翻译标题、正文或全文，可撤销并保留图链 | 指定翻译的文字 |
| **文生图 / 图生图** | 图文图片区输入提示词生图，或选已有图作参考图追加到当前图文 | 提示词及所选参考图 |
| **AI 生成封面** | 长文「更多工具 → AI 生成封面」，6 种预设风格或自定义提示词，3:4 裁剪 | 文章标题与正文节选 / 提示词 |
| **AI 选题（验证版）** | 基于近 40 条手填复盘、近期热点（HN / Tavily）或两者结合推荐角度，支持四组对照盲测 | 标题 / 平台 / 类型（可选相对表现）及检索摘要，不发原互动数与素材库；详见[验证报告](docs/AI选题助手验证报告.md) |

<a id="定时采集与运营"></a>

## 定时采集与运营（开发者版）

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/batch.png" width="100%" alt="批量采集页，左侧显示单次进度和今日累计，右侧列出素材入库和各平台存稿情况" />
      <p><strong>8 平台定时批量采集与同步</strong><br />支持小红书、X、Instagram、Facebook、Pinterest、Threads、抖音、快手；左侧按平台设条数与定时，右侧一键按平台筛选入库与草稿结果。</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/operations.png" width="100%" alt="运营面板中三个平台分别设置了浏览、点赞和评论，右侧显示执行结果" />
      <p><strong>多平台关键词运营</strong><br />针对小红书、Instagram 和掘金沸点，分别配置浏览、点赞、AI 评论、停留区间、排除词与工作时段，常用组合可存为「我的方案」。</p>
    </td>
  </tr>
</table>

- **批量采集与定时运行**：支持首页推荐与关键词搜索，默认跳过已采帖子；任务在浏览器后台运行，关闭采集页不中断（保持浏览器开启）。可设定每天本地时间自动开新一轮，不抵扣手动条数，错过不补跑。
- **AI 筛选与排除**：配置写作 AI 后，首页推荐支持「AI 关键词筛选」，推荐与搜索均支持「AI 排除内容」（结合标题、正文、配图及视频封面按类别跳过，接口异常时停止当前平台，不放行未审帖子）。
- **采集后自动同步**：可为每个来源设置「整轮采完后」或「每采一条」自动送到图文 / 长文草稿箱；直接发布需先开启平台「自动发布」并在批量页二次确认。
- **关键词运营**：支持「总配置」与单平台独立规则；支持分批执行、跨午夜工作时段与「每天重复」；遇登录验证、平台限制或互动结果不明自动停止。

> [!CAUTION]
> **点赞和 AI 评论默认关闭。** 开启后墨川将使用当前登录账号自动互动；AI 评论会发送符合条件的内容（前 4,000 字符）给所选 AI 生成并复检（每条最多调两次模型，可能产生费用），通过检查后**公开发表，无需逐条确认**。每平台默认每天最多 3 条（可调 1–20 条，按自然日累计）。请遵守平台规则，并保持浏览器开启。

<details>
<summary><strong>后台采集机制、异常恢复与平台细则</strong></summary>

- **折叠静音标签组**：开启「后台采集」后任务在折叠静音标签组内运行；页面被浏览器暂停时会在原页重试恢复并保留已入库素材，仍受限时可关闭「后台采集」改用独立窗口。请勿手动修改标签组。
- **翻页防停滞与去重**：Instagram 首页或搜索暂无新帖时会等待复查、翻页并在限次内刷新原页（不重采已处理帖子，连续无新帖或达上限即停并说明原因）。
- **异常跳过**：某平台需登录、验证或超时会在「采集结果」顶部提示并自动继续下一平台；小红书采集使用[网页版首页](https://www.xiaohongshu.com/explore)登录态，如提示设备超限请先在网页重新登录。
- **运营抓取规则**：小红书匹配标题、Instagram 匹配配文与话题标签、掘金沸点从[最新列表](https://juejin.cn/pins/new)本地匹配正文与话题（评论仅发至主帖下）。

</details>

<a id="让-agent-帮你采集"></a>

## 让 Agent 帮你采集

开发者版可通过本机的**墨川连接器**，将采集能力以 MCP 工具开放给 **Codex、Claude Code、Cursor** 等客户端。

1. 在「设置 → Agent 连接」开启「允许 Agent 控制」并按提示完成配对（需 Node.js 18+，采集 Instagram 首页需连接器 `0.3.0+`）。
2. 连上后直接发给 Agent：

```text
用墨川采集 Instagram 首页的 5 条帖子，存进素材库。
```

支持采集小红书与 Instagram 首页、按链接单篇采集、查询进度与停止任务；**不提供点赞和发布接口**，关键词批量采集请使用「批量采集」。

相关文档：[Agent 安装说明](connector/AGENT_INSTALL.md) · [连接器与故障排查](connector/README.md)

<a id="数据只存在浏览器里"></a>

## 数据与隐私

- **本地优先**：文稿、素材与设置保存在当前浏览器的本地数据库（IndexedDB），墨川无云端账号与云同步；误删内容在「最近删除」中保留 30 天。
- **清晰的网络边界**：仅在采集、账号检测、运营和推送时访问对应平台；使用 AI 或翻译时，仅将当前操作涉及的文字或参考图发给你配置的服务商（可能产生费用）；开发者版会访问 GitHub 检查更新，开启 Agent 时仅连本机连接器。详见[隐私政策](https://quick-z.github.io/inkstream/store/privacy.html)。

<a id="更新与备份"></a>

### 更新与备份

在「设置 → 备份与恢复」导出 / 导入 ZIP。**备份文件未加密，请妥善保管；卸载扩展、清除数据或切换版本前请务必先备份。**

- **备份内容与恢复**：包含长文 / 图文平台稿、素材收藏、合集、内容计划与手填复盘（素材库视频需单独勾选）；AI 密钥、视频草稿、推送回执留在本机。恢复时同稿保留较新版本，已有设置优先保留本机值。
- **更新方式**：商店版由浏览器自动更新。开发者版下载新版 ZIP 覆盖解压到原目录 → 在扩展管理页点墨川卡片刷新 → 刷新已打开的平台页。*若从 `1.5.0` 或更早版本升级，扩展 ID 会变化，请先备份再迁移。*

<a id="文档导航"></a>

## 文档导航

| 想了解 | 入口 |
| :--- | :--- |
| 墨川怎么用 | [墨川官网](https://quick-z.github.io/inkstream/) · [快速开始](#快速开始) |
| 最近更新了什么 | [更新日志](CHANGELOG.md) · [发布记录](https://github.com/Quick-Z/inkstream/releases) |
| 哪些平台已经实测 | [平台适配状态](STATUS.md) |
| 怎么分享和导入排版主题 | [主题码说明](THEMES.md) |
| 怎样配置 Agent 连接器 | [连接器说明](connector/README.md) · [安装与更新](connector/AGENT_INSTALL.md) |
| 怎样参与开发与反馈 | [界面规范](docs/UI-SPEC.md) · [打包规范](docs/打包规范.md) · [反馈问题](https://github.com/Quick-Z/inkstream/issues) |

<details>
<summary><strong>参与开发</strong> — 本地检查、版本号规则与打包命令</summary>

使用 **Node.js 24**（与 CI 一致），以下命令仅用于本地开发：

```bash
npm ci
npm run lint
npm test
npm run check
```

- `npm run check` 依次执行 lint 和测试。修改排版或 Markdown 转换时，请先核对 `test/__snapshots__/` 差异，确认无误后再运行 `node --test --test-update-snapshots "test/**/*.test.js"`。
- **版本号**：采用语义化版本 `主.次.修`，唯一来源是 `manifest.json` 的 `version`。仅改版本号的提交写 `chore: 版本号改为 X.Y.Z`，功能提交不写版本号。
- **打包发布**：按[打包规范](docs/打包规范.md)执行，`npm run pack:dev` 生成开发者版，`npm run pack:store` 生成 Chrome / Edge 商店版。

</details>

## 关于作者

我最早写墨川，只是想把同一篇文章放进几个平台的草稿箱，省下反复贴图和调格式的时间。墨川免费使用，没有内购，欢迎使用和反馈。

<details>
<summary><strong>关注作者</strong> — 德育处主任 · 雷猴世界</summary>

「德育处主任」分享 AI、编程、办公技巧和墨川的更新用法；「雷猴世界」记录游戏、动漫和日常随拍。

| 账号 | 公众号 | 小红书 |
| :---: | :---: | :---: |
| **德育处主任** | <img src="assets/qr-deyu-wechat.jpg" width="132" alt="德育处主任公众号" /> | <img src="assets/qr-deyu-xhs.png" width="132" alt="德育处主任小红书" /> |
| **雷猴世界** | <img src="assets/qr-leihou-wechat.jpg" width="132" alt="雷猴世界公众号" /> | <img src="assets/qr-leihou-xhs.png" width="132" alt="雷猴世界小红书" /> |

</details>

---

<p align="center">
  <strong>拿一篇写好的文章，试试拆成卡片。</strong><br /><br />
  <a href="https://chromewebstore.google.com/detail/cfiagbmajecaaojiainmeillihnnpddc"><img src="docs/readme/btn-chrome.svg" height="38" alt="安装到 Chrome" /></a>&nbsp;
  <a href="https://microsoftedge.microsoft.com/addons/detail/gddhcfcknflndmkjbmnkmaodmoeaacnl"><img src="docs/readme/btn-edge.svg" height="38" alt="安装到 Edge" /></a>&nbsp;
  <a href="#开发者版安装"><img src="docs/readme/btn-dev.svg" height="38" alt="下载开发者版" /></a>
</p>
