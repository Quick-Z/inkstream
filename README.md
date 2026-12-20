# 墨川 inkstream

<p align="center">
  <img src="docs/readme/banner.png" width="100%" alt="墨川 inkstream · 浏览器里的内容创作台" />
</p>

<p align="center">
  <strong>收集各处的灵感，写一篇稿，推到多个平台。</strong><br />
  在浏览器里采集素材、做运营、写稿和发视频。
</p>

<p align="center">
  <a href="#快速开始"><img src="docs/readme/start.svg" alt="快速开始" /></a>
  <a href="https://github.com/Quick-Z/inkstream/releases/latest"><img src="docs/readme/download.svg" alt="下载开发者版" /></a>
</p>

<p align="center">
  <a href="https://quick-z.github.io/inkstream/">官网</a> ·
  <a href="#看看实际效果">看效果</a> ·
  <a href="#能做什么">功能</a> ·
  <a href="#让-agent-帮你采集">Agent</a> ·
  <a href="#文档导航">文档</a> ·
  <a href="CHANGELOG.md">更新</a>
</p>

**墨川是一个免费的浏览器扩展，直接使用你在各平台的登录状态。** 假如你在筹备一期「海边散步」，可以把小红书的路线和 Instagram 上的配色参考存进同一个素材库。写完游记，选几段做成图文卡片，再把长文推到公众号和知乎。

**默认只存草稿，或停在发布前。** 长文和图文可按平台单独开启自动发布。批量采集默认只存素材库，直接发布需要另外确认。视频不自动发布。

## 看看实际效果

以下截图来自开发者版，使用海岸旅行示例数据。展开各步骤，看看一条素材怎么变成一篇稿。

![墨川创作台，第一排是素材库、批量采集和运营，下面是三个编辑器和最近使用的内容](docs/readme/home.png)

<details>
<summary><strong>收集灵感</strong>　从一条帖子开始，或按关键词批量找素材</summary>

打开帖子，点工具栏里的墨川，选择「采集本页」。手里只有链接，也可以直接粘贴。

<p align="center"><img src="docs/popup.png" width="380" alt="工具栏弹窗，支持采集本页和粘贴链接" /></p>

回到素材库，图片、正文和原帖地址都在一起。点「转成长文」或「转成图文」就能接着写。

![素材库里的四张海岸风景插画、配文和来源](docs/collect.png)

开发者版可以给每个平台设不同的关键词和每日目标。左边看进度，右边检查哪些帖子已经入库。

![批量采集小红书、X 和 Instagram，查看今天采到的素材](docs/readme/batch.png)

</details>

<details>
<summary><strong>小红书和 Instagram 运营</strong>　先看哪些帖子符合条件，再决定是否点赞</summary>

在「运营」里给小红书设关键词「海边」，再给 Instagram 单独设「coast」。点「仅预览」，就能看到各平台命中的帖子和跳过的原因。

![小红书与 Instagram 分别配置关键词和点赞上限，右侧显示预览结果](docs/readme/operations.png)

</details>

<details>
<summary><strong>写作与分发</strong>　把海边见闻写成长文、排成图文，或配上视频</summary>

用 Markdown 写游记，或导入 Word 文稿（.docx）。选中一句话，可以让 AI 润色，也能直接做成卡片。

![长文编辑器中选中文字后出现提升写作和出卡片入口](docs/screenshot.png)

拖动图片调整顺序，第一张就是封面。右边可以直接看小红书笔记的效果。

![图文编辑器，四张旅行明信片和右侧笔记预览](docs/photo.jpg)

选一段视频，补上标题和简介。视频页保留一份本地草稿。

![视频编辑器中的海边日落示例](docs/readme/video.png)

点「推送」选择目标平台。下面这篇长文选了公众号和稀土掘金。

![长文推送面板，逐个平台显示处理方式和标题字数](docs/readme/push.png)

</details>

## 能做什么

<table>
  <tr><th width="110">入口</th><th>在墨川里能做什么</th></tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/collect.svg" width="34" alt="" /><br /><strong>素材库</strong></td>
    <td>采集当前页，或粘贴帖子链接。按标题、作者找回素材，随时打开原帖。</td>
  </tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/batch.svg" width="34" alt="" /><br /><strong>批量采集</strong></td>
    <td><strong>开发者版</strong> · 从首页推荐或搜索结果找选题。小红书、Instagram 等 8 个平台可分别设置条数和筛选条件。</td>
  </tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/operations.svg" width="34" alt="" /><br /><strong>运营</strong></td>
    <td><strong>开发者版</strong> · 按小红书标题或 Instagram 配文、话题筛选帖子。预览后确认点赞，随时可以停止。</td>
  </tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/long.svg" width="34" alt="" /><br /><strong>长文</strong></td>
    <td>用 Markdown 排版，导入 Word 文稿，切换主题。选中一段让 AI 润色，输入 <code>/</code> 可以续写。</td>
  </tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/photo.svg" width="34" alt="" /><br /><strong>图文</strong></td>
    <td>做封面、排图片、写配文，或把自己的长文拆成卡片。推送到小红书、公众号贴图、掘金沸点等平台。</td>
  </tr>
  <tr>
    <td align="center" width="110"><img src="app/home-art/video.svg" width="34" alt="" /><br /><strong>视频</strong></td>
    <td>选择本地视频，填写标题和简介。支持的平台和实测进度见<a href="STATUS.md">视频适配状态</a>。</td>
  </tr>
</table>

## 快速开始

适用于 Chrome、Edge、Brave、Arc 等浏览器，需 Chromium 116 或更高版本。无需注册墨川账号。

- **商店版**　[Chrome 应用商店](https://chromewebstore.google.com/detail/cfiagbmajecaaojiainmeillihnnpddc) · [Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/gddhcfcknflndmkjbmnkmaodmoeaacnl)<br />
  采集单篇帖子、整理素材、编辑和推送。浏览器自动更新。
- **开发者版**　[下载 ZIP](https://github.com/Quick-Z/inkstream/releases/latest) · [安装步骤](#开发者版安装)<br />
  另含批量采集、小红书和 Instagram 运营、Agent 连接、飞书和 YouTube 采集、整帖下载。

商店版的单篇采集与素材库从 Chrome 版 1.9.0、Edge 版 2.0.0 起提供。安装前可在商店核对当前版本。

> **换版本前先备份。** 两个版本的数据不互通。在原版本打开「设置 → 备份与恢复」导出，装好新版本后在同一位置导入。确认文稿和素材都在，再卸载旧版。

### 开发者版安装

1. 在 [GitHub Releases](https://github.com/Quick-Z/inkstream/releases/latest) 的 **Assets** 下载 `inkstream-x.y.z.zip`。解压到一个长期保留的目录。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选中解压后包含 `manifest.json` 的 `inkstream` 文件夹。把墨川固定到工具栏。

<details>
<summary>备用下载、校验文件和从源码安装</summary>

GitHub 访问不便时，可以用[作者的百度网盘](https://pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA?pwd=lhsj)，提取码 `lhsj`。只从这两个来源下载。将下面的文件名换成实际版本，核对对应 Release 公布的 SHA-256，结果不一致请勿安装。

```bash
# macOS
shasum -a 256 inkstream-x.y.z.zip
# Linux
sha256sum inkstream-x.y.z.zip
# Windows
certutil -hashfile inkstream-x.y.z.zip SHA256
```

也可以克隆本仓库，直接加载仓库根目录。扩展本身无需安装依赖或构建。

</details>

在首页右上角或「设置 → 界面主题」选择**浅色、深色、跟随系统**，默认跟随系统。打开的墨川页面会一起切换，长文纸面和平台预览保持原有配色。

### 试着推第一篇草稿

1. **登录平台。** 在同一个浏览器里登录来源和目标平台。到「设置 → 平台账号」点「检测账号」。
2. **采集一篇自己的帖子。** 在帖子详情页点「采集本页」。商店版默认保存可见文字和来源，需要图片或直连视频时，勾选你有权使用的媒体并按提示授权。
3. **改成新稿。** 从素材库选「转成长文」或「转成图文」，改标题、排图片。也可以从首页新建空白稿。
4. **推到草稿箱。** 点「推送」，选平台，核对后点「开始推送」。完成后查看回执，到平台补齐封面、标签等信息。

<details>
<summary>查看平台账号和登录状态入口</summary>

![设置中的平台账号页面，点检测账号可检查当前浏览器的登录状态](docs/platforms.png)

</details>

## 让 Agent 帮你采集

开发者版可以通过本机的墨川连接器，把采集任务交给 Codex、Claude Code、Cursor 等支持 MCP 的客户端。

在「设置 → Agent 连接」打开「允许 Agent 控制」，按提示完成配对。连接器需要 Node.js 18 或更高版本，采集 Instagram 首页请使用 0.3.0 或更新的连接器。连上后，可以把下面这句话发给 Agent。

```text
用墨川采集 Instagram 首页的 5 条帖子，存进素材库。
```

Agent 可以采集小红书和 Instagram 首页，也可以按链接采集单篇内容、查询进度、停止任务。它没有点赞和发布接口。关键词采集请用「批量采集」。[安装说明](connector/AGENT_INSTALL.md) · [连接器与故障排查](connector/README.md)

## 更多用法

<details>
<summary><strong>采集</strong>　平台范围、批量任务与后台标签组</summary>

**单篇采集**覆盖公众号、小红书、抖音、快手、微博、知乎、B 站、今日头条、豆瓣、Instagram、X、Facebook、Reddit、TikTok、Threads、Pinterest、Bluesky。开发者版另支持飞书和 YouTube。只采集你有权使用的内容，使用前请确认平台规则和原作者授权。

**页面采集按钮**可在设置中按平台开启。在小红书、Instagram、X、Facebook 和 Reddit 把鼠标移到帖子上即可转存。商店版的悬浮转存只保存可见正文和来源。开发者版还可以下载整帖，或在飞书文档页使用右上角的按钮。

**批量采集**支持小红书、X、Instagram、Facebook、Pinterest、Threads、抖音和快手。每个平台默认每天 10 条，可单独修改。点「开始采集」后保持批量采集页打开。入库成功才计数，遇到登录或验证会跳过该平台。完成验证后重新开始，可以补齐当天剩余的条数。

在批量采集页开启「定时采集」，选择每天的本地时间（默认 10:00）。浏览器运行时，墨川会在指定时间复用或自动打开批量采集页，按已启用平台的剩余额度采集。运行期间请保留该页。已有任务运行或当天已采满时会跳过，退出浏览器期间错过的任务不会补跑。关闭定时只影响后续任务。

**采集后同步**。点击来源平台旁的设置按钮，在「采集后」选择「同步到平台」。图文和纯文字分别勾选目标平台，纯文字会转成长文。每篇附上原作者和原链接，视频只入库。

- 「整轮采完后」会等所有已开启的来源跑完，再按入库顺序逐篇同步本轮素材。「每采一条」会同步完这一条再继续采集。旧版的推草稿设置保留逐条同步。
- 每个目标默认存草稿，没有草稿箱的平台停在发布前。要直接发布，先到「设置 → 自动发布」开启对应平台，再在勾选的目标旁选择「直接发布」并确认。手动和定时采集都会使用该设置。请确认账号和转载授权，遵守平台规则。
- 停止任务会保留已入库素材并取消剩余同步，已经提交的操作无法撤回。查看「采集结果」可核对各平台的发布、草稿和待确认状态。遇到验证或未收到发布回执时，请先到平台核实。

开启「后台采集」后，墨川会把采集页放进一个折叠、静音的标签组。如果浏览器冻结了组内页面，墨川会尝试展开仅含两个采集页的标签组，不会切到前台。请勿手动更改标签组。标签预览、历史记录或开启同步的其他设备上仍可能看到这些页面。

Instagram 首页可能在后台反复显示同一批推荐。墨川会先在原标签页翻页和刷新。仍然没有新帖时，默认在屏幕右下角打开一次不抢焦点的静音小窗，只读取推荐列表，拿够链接就关闭。需要全程不弹窗，可以在「Instagram 采集设置」里关闭「后台推荐不足时用静音小窗补采」。推荐不足会显示「未采满」，已保存的帖子和今日进度都会保留。

如果某个平台要求登录、验证，或打开页面、读取列表、采集单帖超时，墨川会在「采集结果」顶部提示原因，跳过该平台，继续下一个。点「打开平台」处理后，再点「开始采集」补齐剩余额度。遇到限制后台加载的网站，可以关闭「后台采集」改用独立窗口。手动点「停止」会结束整轮任务。

小红书采集使用[网页版首页](https://www.xiaohongshu.com/explore)的登录状态。即使创作服务平台已登录，网页版仍可能提示「电脑设备登录超限」，请按网页提示重新登录。Instagram 后台首页没有显示帖子链接时，墨川会从该页已加载的推荐数据中识别帖子，并按帖子编号去重。

</details>

<details>
<summary><strong>运营</strong>　怎样控制关键词、排除词和点赞数量</summary>

开发者版支持小红书和 Instagram。Instagram 默认关闭，在「运营平台」里开启后可以沿用默认规则，或点「单独设置」。每个平台默认最多 5 条，可设为 1 到 20 条。

小红书匹配标题。Instagram 会逐条打开搜索结果，匹配作者配文和话题标签，缩略图描述和评论不参与匹配。多个关键词用逗号或换行分隔，命中任意一个即可。命中排除词、平台标为广告、已赞或状态不明的帖子会跳过。

先点「仅预览」，随后执行时只处理预览里出现过的帖子。也可以直接点「开始点赞」，核对平台和数量后确认。操作使用当前登录账号，请保持运营页打开。遇到验证或结果不明确时会停止，结果只保留在当前页。

</details>

<details>
<summary><strong>AI 与翻译</strong>　润色、续写、起标题和翻译全文</summary>

在「设置 → AI 配置」里选择服务商，填入自己的 API Key 和模型。支持 OpenAI 兼容接口和 Anthropic Messages，也可以配置自建服务。模型列表拉取失败时可以手动填写。

- **润色与续写**　选中同一段内的文字，点「提升写作」查看改动。输入 `/` 选「AI 续写」，会参考光标前后的文字。点「接受」才写入，按 Esc 放弃。
- **起标题**　长文和图文都能根据正文节选拟标题。超过目标平台的字数限制时，可在推送前让 AI 根据原标题另拟短标题。
- **翻译**　选 Google 翻译或已配置的 AI 服务，翻译标题、正文或全文。可撤销，图片和链接地址保留。

</details>

<details>
<summary><strong>分发</strong>　支持哪些平台，什么情况下会直接发布</summary>

| 内容 | 可选平台 |
| --- | --- |
| 长文 | 微信公众号、稀土掘金、思否、CSDN、博客园、51CTO、知乎、头条号、什么值得买、小红书写长文、Reddit、观猹 |
| 图文 | 小红书、公众号贴图、掘金沸点、Instagram、X、Facebook、Reddit、观猹 |
| 视频 | 小红书、公众号视频、抖音、TikTok、Instagram Reels、YouTube |

「设置 → 开头结尾」可以按内容类型和平台配置固定段落，推送时加上，原稿保留。

**只有在「设置 → 自动发布」里单独开启的平台，手动推送长文或图文时才会尝试直接发布。** 开启后内容可能立即公开。公众号需要扫码，视频始终由你确认发布。遇到必填分类、标签或声明时，请在平台页面补齐。

</details>

### 已知限制

- **网页没有草稿箱时，请保留标签页。** 掘金沸点、Instagram 和观猹会停在发布前，关闭或刷新可能丢失已填内容。墨川仍保留原稿。掘金沸点的标题和正文合计最多 1000 字，最多 9 张图，自动发布开关与掘金长文相互独立。
- **Reddit** 需要先填目标社区。草稿只保留文字，图片和视频请在发布前手动补充。
- **视频** 单个文件最大 2 GB。公众号视频和抖音部分步骤需要手动完成，TikTok 和 Instagram Reels 仍待实测。平台改版也可能影响采集和推送，请以[各平台实测记录](STATUS.md)和实际页面为准。

<a id="数据只存在浏览器里"></a>

## 数据与隐私

文稿和素材默认保存在当前浏览器的本地数据库中，墨川没有云端同步。误删的长文、图文和素材可在「最近删除」中保留 30 天。卸载扩展、清除扩展数据或更换设备前，请先导出备份。

采集、账号检测、运营和推送会访问对应平台。AI 写作和翻译会把相关文字发给你选的服务商。开发者版还会访问 GitHub 检查更新，启用 Agent 后会连接本机的墨川连接器。详见[隐私政策](https://quick-z.github.io/inkstream/store/privacy.html)。

### 更新与备份

- **备份和恢复**　在「设置 → 备份与恢复」导出 ZIP。需要素材库里的视频时请单独勾选。API Key 和视频编辑器里的草稿不在备份内，请另存原视频。恢复时先预览，同一篇稿件保留较新版本。
- **商店版更新**　由浏览器管理。文稿也可以从长文或图文编辑器单独下载。
- **开发者版更新**　下载并解压新版，覆盖原扩展目录，在扩展管理页点墨川卡片上的刷新按钮，再刷新已打开的平台页面。若从 1.5.0 或更早版本升级，扩展 ID 会变化，请先备份再迁移。

## 文档导航

| 想了解 | 文档 |
| --- | --- |
| 最近更新了什么 | [更新日志](CHANGELOG.md) · [发布记录](https://github.com/Quick-Z/inkstream/releases) |
| 哪些平台已经实测 | [平台适配状态](STATUS.md) |
| 怎么分享和导入排版主题 | [主题码](THEMES.md) |
| 怎样配置 Agent | [连接器](connector/README.md) · [安装与更新](connector/AGENT_INSTALL.md) |
| 怎样参与开发 | [界面规范](docs/UI-SPEC.md) · [打包规范](docs/打包规范.md) · [反馈问题](https://github.com/Quick-Z/inkstream/issues) |

<details>
<summary><strong>参与开发</strong>　运行测试、管理版本号和打包</summary>

### 开发与检查

使用 Node.js 24，与 CI 保持一致。以下命令只用于本地开发。

```bash
npm ci
npm run lint
npm test
npm run check
```

`npm run check` 会依次执行 lint 和测试。修改排版或 Markdown 转换时，请先检查 `test/__snapshots__/` 的差异，确认符合预期后再运行 `node --test --test-update-snapshots "test/**/*.test.js"`。

### 版本号

- 使用语义化版本 `主.次.修`。唯一来源是 `manifest.json` 的 `version`，打包脚本自动读取。后台协议、适配器和采集器各自的内部版本独立维护。
- 每次发布对应一个 `vX.Y.Z` 标签、一节更新日志和一个 Release。未发布的中间改动合并到下一次发布。仅修改版本号的提交使用 `chore: 版本号改为 X.Y.Z`，功能提交不写版本号。
- 按[打包规范](docs/打包规范.md)完成检查和发布。`npm run pack:dev` 生成 GitHub 和网盘的开发者版，`npm run pack:store` 生成 Chrome 和 Edge 的商店版。

</details>

## 关于作者

我最早写墨川，是想把同一篇文章放进几个平台的草稿箱，省下反复贴图和调格式的时间。墨川免费使用，没有内购。

<details>
<summary>德育处主任 · 雷猴世界</summary>

「德育处主任」分享 AI、编程、办公技巧和墨川的更新用法，也欢迎来留言。「雷猴世界」记录游戏、动漫和日常随拍。

| 账号 | 公众号 | 小红书 |
| :---: | :---: | :---: |
| **德育处主任** | <img src="assets/qr-deyu-wechat.jpg" width="132" alt="德育处主任公众号" /> | <img src="assets/qr-deyu-xhs.png" width="132" alt="德育处主任小红书" /> |
| **雷猴世界** | <img src="assets/qr-leihou-wechat.jpg" width="132" alt="雷猴世界公众号" /> | <img src="assets/qr-leihou-xhs.png" width="132" alt="雷猴世界小红书" /> |

</details>
