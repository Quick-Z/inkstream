# 墨川 inkstream — 商店上架素材

版本 1.0.0 · 打包文件 `store/build/inkstream-1.0.0.zip`（558 KB，72 个条目）

---

## 1. 基本信息

| 字段 | 值 |
| --- | --- |
| 名称 | 墨川 inkstream |
| 版本 | 1.0.0 |
| 分类（Chrome） | 生产力工具 / Productivity |
| 分类（Edge） | Productivity |
| 语言 | 中文（简体） |
| 官网 | https://github.com/Quick-Z/inkstream |
| 支持邮箱 | leihou2077@gmail.com |
| 隐私政策 | 见第 6 节，需托管成公开网址 |

---

## 2. 简短描述（Chrome 上限 132 字符）

```
把长文和图文写进公众号、小红书、知乎、掘金等 13 个平台的草稿箱。图片走平台自己的上传器，只存草稿，绝不替你发布。
```

字符数：62

---

## 3. 详细描述

```
墨川是一支笔，不是一个发布按钮。

写一次，把稿子推进各个平台的草稿箱，最后那个「发布」永远留给你自己按。


■ 采集

· 公众号、小红书、Instagram、X、Facebook 五个平台的帖子，点一下工具栏图标就采下来。
· 正文转成 Markdown，图片和视频存的是原图原视频，不打平台水印。
· 不在帖子页也行：把链接或整段分享文案粘进来，一样能采。
· 采集跑在后台，弹窗关了、切到别的标签页都还在继续。


■ 编辑

· 长文用 Markdown 写，所见即所得地改，标题就是标题、图片直接显示。
· 也能直接导入 Word（.docx）：标题、列表、表格、图片、链接、粗斜体都转成编辑器语法，字体字号交给主题统一处理。
· 图文是图片配短文：第一张就是封面，可以拖着排序，右侧按 3:4 的笔记卡片实时预览。
· 多套主题随时切换，编辑区看到的就是推出去的样式。


■ 分发

· 一篇稿子推到 13 个平台的草稿箱：公众号、掘金、思否、CSDN、博客园、51CTO、知乎、头条号、什么值得买、小红书（图文）、小红书（长文）、X、Facebook。
· 图片走平台自己的上传器，落在平台图床，发布之后不会出现外链裂图。
· 设置页会读一遍浏览器的登录态，告诉你哪些平台现在能推、哪些还没登录。


■ 只到草稿

这是墨川唯一的原则：发不发布，从来不是工具该替你决定的事。
代码里显式排除了所有含「发布 / 发表 / 群发 / 提交 / 发送」的按钮，只点「保存草稿」。
封面、标签、定时、可见范围这些只有你清楚，留给你自己补。

Instagram 是例外：网页版没有草稿箱，墨川只能把内容填好、停在分享前的那个页面，最后仍然由你手动点发布。


■ 数据在哪

文稿、图片、采集记录全部存在这台电脑的浏览器本地（IndexedDB），不上传任何服务器。
墨川没有账号体系，也没有后端。卸载扩展，这些数据跟着一起消失。
唯一读到的账号信息，是用来判断「这个平台有没有登录」的登录凭证 Cookie 是否存在——只判断有没有，不读取值，不保存，不上传。


■ 已知限制

· 平台改版会让选择器失效。适配器找不到编辑区时会返回错误文案，不会乱点。
· 图片走平台上传器，每张都要等平台返回地址，一篇十图的文章大约 20-40 秒。
· 标题会被平台截断：头条号 30 字、公众号 64 字、小红书 20 字。
· 水印只保证「不取平台加水印的那一版」，作者压进画面的字和 logo 去不掉。


需要 Chrome / Edge 111 以上内核。装完先在要用的平台各登录一次，登录态由浏览器自己保存，墨川不接触账号密码。

功能全部免费，没有内购，没有套路。
```

---

## 4. 单用途说明（Chrome「Single purpose」字段 / Edge 对应字段）

```
把写好的内容搬进多个内容平台的草稿箱。

采集、编辑、分发三步都服务同一个目的：让作者在一个地方完成「素材进来 → 成稿 → 落到各平台草稿」这条链路，而不必在十几个后台之间来回粘贴。扩展不发布内容、不注入广告、不修改搜索结果、不替换新标签页，也不提供与内容分发无关的功能。
```

---

## 5. 权限用途说明

### 5.1 API 权限

| 权限 | 用途 |
| --- | --- |
| `tabs` | 推送时在后台复用或新开目标平台的标签页，推送结束后关闭自己开的临时标签页；工具栏弹窗也需要打开扩展自己的页面。 |
| `scripting` | 平台页面已经打开时，把适配器脚本注入进去读取编辑器状态、重试因页面未加载完而失败的操作。 |
| `storage` | 保存文稿索引、设置项、主题配置和采集任务进度（chrome.storage）。 |
| `unlimitedStorage` | 采集下来的图片和视频以 Blob 形式存在本地 IndexedDB，一篇带视频的帖子可能上百 MB，普通配额不够用。 |
| `cookies` | **只用于判断「某平台是否已登录」**：检查指定名称的登录凭证 Cookie 是否存在，不读取 Cookie 的值，不保存，不上传。没有它，设置页无法告诉用户哪些平台可以直接推送。 |
| `alarms` | 推送和采集过程中轮询任务进度（每 30 秒一次），任务结束后立即清除。 |
| `declarativeNetRequestWithHostAccess` | 采集公众号、小红书、Instagram、X、Facebook 的图片和视频时，给 CDN 请求补上平台自己的 Referer。这些 CDN 有防盗链，不带 Referer 会直接 403，采不到原图原视频。规则只匹配 5 个 CDN 域名的图片/媒体请求，不改动其他任何站点。 |

### 5.2 主机权限

| 域名 | 用途 |
| --- | --- |
| `mp.weixin.qq.com`、`*.weixin.qq.com` | 公众号后台写草稿；采公众号文章 |
| `juejin.cn`、`*.juejin.cn` | 掘金写草稿 |
| `segmentfault.com`、`*.segmentfault.com` | 思否写草稿 |
| `editor.csdn.net`、`blog.csdn.net`、`*.csdn.net` | CSDN 写草稿 |
| `i.cnblogs.com`、`*.cnblogs.com` | 博客园写草稿 |
| `blog.51cto.com`、`*.51cto.com` | 51CTO 写草稿 |
| `zhuanlan.zhihu.com`、`*.zhihu.com` | 知乎写草稿 |
| `mp.toutiao.com`、`*.toutiao.com` | 头条号写草稿 |
| `post.smzdm.com`、`*.smzdm.com` | 什么值得买写草稿 |
| `creator.xiaohongshu.com`、`www.xiaohongshu.com`、`*.xiaohongshu.com` | 小红书图文 / 长文写草稿；采小红书笔记 |
| `www.instagram.com`、`*.instagram.com` | Instagram 填内容；采帖子 |
| `x.com`、`twitter.com`、`*.x.com`、`*.twitter.com` | X 写草稿；采帖子 |
| `www.facebook.com`、`m.facebook.com`、`web.facebook.com`、`*.facebook.com` | Facebook 写草稿；采帖子 |
| `*.qpic.cn`、`*.xhscdn.com`、`*.cdninstagram.com`、`*.fbcdn.net`、`*.twimg.com`、`cdn.syndication.twimg.com` | 采集时下载原图原视频的 CDN 域名 |

> 说明：manifest 里为了同时覆盖主域和子域，同一平台会出现「精确域名 + 通配域名」两行，属于冗余写法。若审核问询，可精简为通配写法后再提交。

### 5.3 远程代码

**否。** 所有 JS 都打包在扩展内，不用 eval 执行远端下发的内容。唯一的内置第三方库是 `app/vendor/markdown-it.min.js`（本地文件）。

---

## 6. 隐私政策

托管 `store/privacy.html` 后把网址填进两个后台。文件已包含 Chrome 要求的 Limited Use 声明。

推荐托管方式：仓库已推到 `github.com/Quick-Z/inkstream`，开启 GitHub Pages 后即为
`https://quick-z.github.io/inkstream/store/privacy.html`。

---

## 7. 数据使用声明（Chrome / Edge 问卷）

| 问题 | 回答 |
| --- | --- |
| 是否收集或使用用户数据 | 是 |
| 身份验证信息（Authentication information） | **是** — 读取登录凭证 Cookie 是否存在，用于显示平台登录状态；不读取值，不上传 |
| 网站内容（Website content） | **是** — 采集用户指定帖子的正文、图片、视频，保存在本地 |
| 个人身份信息 / 健康 / 金融 / 位置 / 网络历史 / 用户活动 | 否 |
| 数据是否出售给第三方 | 否 |
| 数据是否用于与核心功能无关的用途 | 否 |
| 数据是否用于判定信用、放贷 | 否 |
| 是否使用远程代码 | 否 |
| 是否符合 Limited Use | 是 |

---

## 8. 商店素材

| 文件 | 规格 | 用途 |
| --- | --- | --- |
| `store/assets/screenshot-1.png` | 1280×800 | 编辑器：写完停在草稿箱 |
| `store/assets/screenshot-2.png` | 1280×800 | 素材库：粘链接就采下来 |
| `store/assets/screenshot-3.png` | 1280×800 | 平台账号：13 个平台 |
| `store/assets/screenshot-4.png` | 1280×800 | 图文编辑器 |
| `store/assets/screenshot-5.png` | 1280×800 | 工具栏弹窗采集 |
| `store/assets/promo-440x280.png` | 440×280 | Chrome 小型宣传图 |
| `store/assets/logo-300x300.png` | 300×300 | Edge 商店徽标 |
| `assets/icon128.png` | 128×128 | 商店图标（已在 zip 内） |

---

## 9. 提交前必须由本人完成的事

1. **Chrome 开发者账号注册 + 5 美元一次性费用**（用 leihou2077@gmail.com，需信用卡，Google 会做身份验证，可能需要 1-2 天）。
2. **Edge 合作伙伴中心注册**（免费，用 yz421321327@live.com）。
3. 两个后台的登录密码 / 二次验证 —— 我无法代填。
4. 隐私政策页面上线后的公开网址。
