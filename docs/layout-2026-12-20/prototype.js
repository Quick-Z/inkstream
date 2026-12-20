/* 交互原型。数据仅存于当前页面内存，固定 2026-12-20 为示例中的今天。 */
const root = document.querySelector("#screen"),
  demo = document.querySelector("#demo"),
  dialog = document.querySelector("#dialog");
const paths = {
  down: "m6 9 6 6 6-6",
  back: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  gear: "M9 4l1-2h4l1 2 3 1 2 0 2 4-2 2v3l2 2-3 4-3-1-2 1-1 2H9l-1-3-2-1-2 1-3-4 2-2v-3L2 8l2-4 3 1z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  moon: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z",
  system: "M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2zM12 17v4m-4 0h8",
  close: "m6 6 12 12M18 6 6 18",
  check: "m5 12 4.5 4.5L19 7",
  plus: "M5 12h14M12 5v14",
  more: "M5 12h.3m6.7 0h.3m6.7 0h.3",
  plan: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zM8 3v4m8-4v4M3 10h18m-13 5h4",
  history: "M3 12a9 9 0 1 0 2.7-6.5L3 8m0-5v5h5M12 7v5l4 2",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  link: "M10 13.5a4 4 0 0 0 5.7 0l4-4A4 4 0 0 0 14 3.8l-2 2M14 10.5a4 4 0 0 0-5.7 0l-4 4A4 4 0 0 0 10 20l2-2",
  play: "M7 4 20 12 7 20Z",
  star: "m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
  folder: "M3 6q0-2 2-2h5l3 3h6q2 0 2 2v10H3z",
  send: "M21 3 3 10l7 3 3 8zm0 0L10 13",
  filter: "M4 5h16M7 12h10m-7 7h4",
  eye: "M2 12q10-16 20 0-10 16-20 0zm13 0a3 3 0 1 0-6 0 3 3 0 1 0 6 0",
  plusbox: "M5 4h14q1 0 1 1v14q0 1-1 1H5q-1 0-1-1V5q0-1 1-1M7 12h10M12 7v10",
  edit: "m5 15 12-12 4 4-12 12-6 2zM14 6l4 4",
  list: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-9v.5",
};
const icon = (id) =>
  `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="${id === "more" ? 3.3 : 1.7}"><path d="${paths[id]}"/></svg>`;
const art = (id) => `<span class="art" aria-hidden="true" data-art="${id}"></span>`;
const img = (n, cls = "thumb") => `<img alt="" class="${cls}" src="art/cover${n % 6}.jpg">`;
const sites = {
  xhs: "小红书",
  wechat: "微信公众号",
  instagram: "Instagram",
  x: "X",
  zhihu: "知乎",
  juejin: "稀土掘金",
  youtube: "YouTube",
  facebook: "Facebook",
  tiktok: "TikTok",
  reddit: "Reddit",
};
let siteNo = 0;
const site = (id) => brands[id].replaceAll("ink-ig-grad-", `ig${++siteNo}-`);
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const labels = {
  home: "首页",
  batch: "批量采集",
  operations: "运营",
  collect: "素材库",
  long: "长文",
  photo: "图文",
  video: "视频",
  plan: "内容计划",
  history: "推送记录",
  settings: "设置",
  popup: "工具栏弹窗",
};
const nameOf = { sun: "浅色", moon: "深色", system: "跟随系统" };
const dev = ["batch", "operations"],
  content = ["collect", "long", "photo", "video"],
  org = ["plan", "history"];
const prefs = {
  界面与写作: ["界面主题", "排版主题", "图片引用格式", "编辑器语法"],
  平台与分发: ["平台账号", "页面采集按钮", "开头结尾", "自动发布"],
  扩展能力: ["AI 配置", "Agent 连接"],
  本地与帮助: ["备份与恢复", "清理", "关于与支持"],
};
const docs = [
  ["long", "沿着海岸线，寻找冬日的光", "刚刚", "1,280 字"],
  ["photo", "旧港的蓝调时刻", "今天 14:26", "12 张图", 1],
  ["video", "灯塔以南的三十秒", "今天 12:04", "00:30", 0],
  ["long", "一间临海书店的日常", "昨天 19:12", "862 字"],
  ["photo", "给周末的四张明信片", "昨天 15:48", "4 张图", 2],
  ["long", "散步比抵达更重要", "12 月 18 日", "2,016 字"],
  ["photo", "两种颜色的黄昏", "12 月 17 日", "7 张图", 3],
  ["long", "向北的夜班轮渡", "12 月 16 日", "634 字"],
];
const materials = [
  ["collect", "旧港漫游指南", "今天 15:05", "小红书 · 8 张图", 0],
  ["collect", "等一场海上日落", "今天 14:58", "Instagram · 4 张图", 3],
  ["collect", "沿海小城的独立书店", "今天 11:22", "公众号 · 长文", 2],
  ["collect", "山海之间的慢车", "昨天 20:00", "小红书 · 视频", 1],
  ["collect", "港口蓝调摄影笔记", "昨天 16:22", "Instagram · 9 张图", 4],
  ["collect", "灯塔与潮汐", "昨天 16:12", "公众号 · 长文", 5],
];
const schedule = [
  [-5, "12:00", docs[4][1], "xhs", "photo", true],
  [-3, "15:00", docs[3][1], "wechat", "long", true],
  [-1, "13:00", "潮汐来信", "zhihu", "long", true],
  [0, "16:30", docs[0][1], "wechat", "long", false],
  [0, "20:00", docs[1][1], "xhs", "photo", false],
  [1, "10:00", docs[2][1], "youtube", "video", false],
  [3, "13:00", docs[3][1], "wechat", "long", false],
];
const receipts = [
  ["x", docs[1][1], "待核实", "先检查已发布、审核中和草稿，确认没有这次投稿后才能重推。", "photo"],
  ["instagram", docs[2][1], "待分享", "内容已填入原标签页，请回到平台完成分享。", "video"],
  ["wechat", docs[3][1], "已存草稿", "草稿已保存，可到平台继续编辑。", "long"],
  ["xhs", docs[4][1], "已发布", "已收到平台发布回执。", "photo"],
];
const s = {
  page: "home",
  dark: "sun",
  store: false,
  blank: false,
  tab: "文稿",
  all: false,
  day: 0,
  week: 0,
  plan: "周日历",
  history: "待处理",
  handled: new Set(),
  settings: "界面主题",
  task: "结果",
  running: false,
  preview: false,
  filter: "全部",
  doc: 0,
  material: 0,
  side: "编辑",
  selected: new Set(),
  multi: false,
  starred: new Set([0, 2]),
  custom: false,
  review: null,
  showAll: false,
  returnPage: "home",
  push: false,
};
const btn = (action, html, cls = "", label = "") =>
  `<button type="button" class="${cls}" data-do="${action}" ${label ? `aria-label="${label}" title="${label}"` : ""}>${html}</button>`;
const tool = (action, id, label) => btn(action, icon(id), "icon", label);
const link = (action, title) => btn(action, title + icon("right"), "text small-svg");
const title = (text, actions = "") => `<div class="spread"><h2>${text}</h2>${actions}</div>`;
const pill = (text, style = "") => `<span class="tag ${style}">${text}</span>`;
const seg = (act, arr, current) =>
  `<div class="seg">${arr.map((v) => `<button data-do="${act}:${v}" aria-pressed="${v === current}">${v}</button>`).join("")}</div>`;
const empty = (message, action = "") => `<div class="empty">${art("empty")}${message}${action}</div>`;
const date = (offset) => new Date(2026, 11, 20 + offset, 12);
const dateText = (i) => `${date(i).getMonth() + 1} 月 ${date(i).getDate()} 日`;
const weekday = (i) => "日一二三四五六"[date(i).getDay()];
const pending = () => (s.blank ? 0 : 2 - s.handled.size);
const schedules = () => (s.blank ? [] : schedule);
const weekArray = (week) => Array.from({ length: 7 }, (_, i) => week * 7 + i - 6);
const heat = Array.from(
  { length: 112 },
  (_, i) =>
    [
      0, 1, 0, 0, 0, 3, 0, 0, 0, 1, 2, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 4, 0, 1, 0, 0, 0, 1, 1, 0, 0, 2, 0,
      0, 1, 0, 3, 0, 0,
    ][(i * i * 7 + i * 5 + Math.floor(i / 5)) % 41],
);
heat[111] = 0;
heat[110] = 2;
const pages = () => [["home"], ...(s.store ? [] : [dev]), content, org];
const pageIcon = (id) => (org.includes(id) ? icon(id) : art(id));
const option = (id, txt, current) =>
  `<button data-do="${id}" role="menuitem" class="${current ? "active" : ""}">${txt}${current ? icon("check") : ""}</button>`;
const drop = (id, face, items, cls, label, end = false) =>
  `<div class="drop"><button type="button" class="${cls}" aria-haspopup="menu" aria-expanded="false" title="${label}" aria-label="${label}" data-do="menu:${id}">${face}</button><div id="${id}" class="menu ${end ? "end" : ""}" hidden role="menu" aria-label="${label}">${items}</div></div>`;
function nav() {
  return pages()
    .map((group) =>
      group
        .map((id) =>
          option(
            "go:" + id,
            pageIcon(id) + labels[id] + (id === "history" && pending() ? pill(pending(), "warn") : ""),
            s.page === id,
          ),
        )
        .join(""),
    )
    .join("<hr>");
}
function header() {
  const p = s.page,
    home = p === "home",
    isTask = dev.includes(p),
    editor = ["long", "photo", "video"].includes(p);
  const mode = drop(
    "modes",
    icon(s.dark) + icon("down"),
    Object.keys(nameOf)
      .map((k) => option("mode:" + k, icon(k) + nameOf[k], k === s.dark))
      .join(""),
    "mode",
    "界面主题",
    true,
  );
  let actions = "",
    meta = "";
  if (home) actions = mode;
  if (isTask) {
    meta =
      s.running && p === "batch"
        ? "正在采集 · 18 / 30 条"
        : p === "operations"
          ? "2 个平台 · 最多 10 条"
          : "3 个平台 · 今日 18 / 30 条";
    actions =
      p === "batch"
        ? btn("go:collect", icon("folder") + '<span class="long-label">素材库</span>', "btn", "素材库") +
          btn("run", s.running ? "停止采集" : "开始采集", "primary")
        : btn("preview", "仅预览", "btn") + btn("op", s.preview ? "确认点赞" : "开始点赞", "primary");
  }
  if (p === "collect") actions = btn("paste", icon("plus") + "采集链接", "primary");
  if (editor) {
    meta = "示例文稿";
    const tools =
      p === "long"
        ? ["导入文稿", "下载", "做封面", "拆成卡片", "翻译"]
        : p === "photo"
          ? ["做封面", "下载", "翻译"]
          : ["更换视频", "清空草稿"];
    actions =
      (p === "video" ? "" : btn("list", icon("list") + "文稿列表", "btn mid-only")) +
      btn("newplan", icon("plan") + '<span class="long-label">加入计划</span>', "btn", "加入计划") +
      drop(
        "tools",
        icon("more"),
        tools.map((k) => option("tip:" + k, k)).join("") + "<hr>" + option("go:history", "推送记录"),
        "icon moredots",
        "更多工具",
        true,
      ) +
      btn("push", icon("send") + "推送", "primary");
  }
  if (p === "plan")
    actions = btn(
      s.plan === "复盘" ? "log" : "newplan",
      icon("plus") + (s.plan === "复盘" ? "记录复盘" : "添加日程"),
      "primary",
    );
  if (p === "history") actions = btn("go:plan", icon("plan") + "内容计划", "btn");
  if (p === "settings") actions = btn("back", "返回", "btn");
  else actions += tool("go:settings", "gear", "设置");
  return `<header><div class="bar shell ${home ? "homebar" : "wide"}">${btn("go:home", '<span class="logo"></span><span class="wordmark">墨川</span>', "brand", "回到首页")}<span class="divide"></span>${drop("pages", labels[p] + icon("down"), nav(), "location", "切换页面")}${meta ? `<small class="meta cut">${meta}</small>` : ""}<div class="bar-actions">${actions}</div></div></header>`;
}
function taskCards() {
  return `<div class="tasks">${btn("go:batch", `<strong class="row">批量采集 ${icon("arrow")}</strong><span class="desc">按关键词或首页推荐采集</span><span class="row foot">${s.blank ? "设置来源和每日条数" : `<span>今日入库</span> <b>18 / 30</b> 条`}</span>${s.blank ? "" : '<span class="track"><i style="width:60%"></i></span>'}${art("batch")}`, "hero")}${btn("go:operations", `<strong class="row">运营 ${icon("arrow")}</strong><span class="desc">按关键词预览、筛选与点赞</span><span class="row foot">${site("xhs")}${site("instagram")}<span>${s.blank ? "配置规则" : "2 个平台 · 3 个关键词"}</span></span>${art("operations")}`, "hero pink")}</div>`;
}
function library() {
  return `<nav class="library box" aria-label="内容">${content.map((id, i) => btn("go:" + id, art(id) + `<span><b>${labels[id]}</b><small>${(s.blank ? ["采集与整理", "写长文", "编排图文", "选取视频"] : ["126 条素材", "18 篇文稿", "24 篇图文", "1 份草稿"])[i]}</small></span>`)).join("")}</nav>`;
}
function docrow(row, i) {
  const [key, name, at, info, cover] = row;
  return btn(
    "doc:" + key + ":" + i,
    `${cover == null ? art(key) : img(cover)}<span class="grow"><span class="cut lead">${name}</span><small class="cut">${key === "collect" ? "" : labels[key] + " · "}${info}</small></span><time>${at}</time>`,
    "docrow",
  );
}
function recent() {
  if (s.blank)
    return `<div class="box setup">${title("开始使用", pill("0 / 3"))}<p class="note">已有作品可以直接开始写，也可以先采集一条素材。</p>${[
      ["go:collect", "采集并整理素材"],
      ["go:long", "写第一篇长文"],
      ["pref:平台账号", "检查目标平台登录状态"],
    ]
      .map(([a, b], i) =>
        btn(a, `<span class="tag">${i + 1}</span><span class="grow">${b}</span>${icon("right")}`, "docrow"),
      )
      .join("")}</div>`;
  const list = s.tab === "文稿" ? docs : materials;
  return `<section class="box recent">${title("最近使用", seg("tab", ["文稿", "素材"], s.tab))}<div class="recent-list">${list
    .slice(0, s.all ? list.length : 5)
    .map(docrow)
    .join(
      "",
    )}</div>${btn("all", s.all ? "收起" : `更多${s.tab} ${icon("down")}`, "more small-svg")}</section>`;
}
function weekStrip(big = false) {
  return `<div class="calendar ${big ? "big" : ""}">${weekArray(s.week)
    .map((day) => {
      const events = schedules().filter((r) => r[0] === day);
      return btn(
        "day:" + day,
        `<small>${day === 0 ? "今天" : "周" + weekday(day)}</small><b>${date(day).getDate()}</b>${big ? `<small>${events.length ? events.length + " 项" : "—"}</small>` : "<i></i>"}`,
        `${day === 0 ? "today" : ""} ${s.day === day ? "chosen" : ""} ${events.length ? "event" : ""}`,
        dateText(day) + "，" + events.length + " 项日程",
      );
    })
    .join("")}</div>`;
}
function dayList() {
  const slots = schedules()
    .filter((row) => row[0] === s.day)
    .sort((a, b) => a[1].localeCompare(b[1]));
  return `<div class="agenda">${
    slots.length
      ? slots
          .slice(0, 2)
          .map((r) =>
            btn(
              "slot:" + schedule.indexOf(r),
              `<time>${r[1]}</time><span class="grow"><b class="cut">${esc(r[2])}</b><small>${sites[r[3]]} · ${labels[r[4]]}${r[5] ? " · 已处理" : ""}</small></span>${icon("right")}`,
              "slot",
            ),
          )
          .join("")
      : '<p class="note">当天没有日程</p>'
  }${slots.length > 2 ? link("go:plan", `另有 ${slots.length - 2} 项`) : ""}</div>`;
}
function planCard() {
  const r = schedules().find((row) => row[0] === 0 && !row[5]);
  const summary = btn(
    "go:plan",
    `<span class="grow"><b class="cut lead">${r ? `${r[1]} · ${esc(r[2])}` : "今天没有日程"}</b><small>内容计划 · ${dateText(0)} 周日</small></span>`,
    "compact-plan",
  );
  const mobile = `<div class="compact-side">${summary}${pending() ? btn("go:history", "待处理 " + pending(), "tag warn") : ""}${tool("newplan", "plus", "添加日程")}</div>`;
  const full = `<div class="desk-plan"><div class="spread"><div class="datehead row"><b>${dateText(s.day)}</b>周${weekday(s.day)}</div>${link("go:plan", "内容计划")}</div>${weekStrip()}${dayList()}${btn("newplan", icon("plus") + "添加日程", "action small-svg")}</div>`;
  return `<section class="box agenda-card">${mobile}${full}</section>`;
}
function pendingCard() {
  return pending()
    ? `<section class="box pendingbox">${title(`<span class="row">推送待办 ${pill(pending(), "warn")}</span>`, link("go:history", "查看记录"))}${receipts
        .slice(0, 2)
        .map((row, i) =>
          s.handled.has(i)
            ? ""
            : btn(
                "receipt:" + i,
                `${site(row[0])}<span class="grow"><b class="cut lead">${row[1]}</b><small>${sites[row[0]]}</small></span>${pill(row[2], "warn")}`,
                "case",
              ),
        )
        .join("")}</section>`
    : "";
}
const heatHint = (i) => `${dateText(i - 111)} · ${heat[i] ? heat[i] + " 条记录" : "暂无记录"}`;
function heatmap() {
  return `<section class="box heat">${title("发布记录", link("review", "复盘"))}<div class="heat-head"><span>9 月</span><span>10 月</span><span>11 月</span><span>12 月</span></div><div class="heat-line"><div class="axis">${["一", "", "三", "", "五", "", "日"].map((x) => `<span>${x}</span>`).join("")}</div><div class="dots" role="group" aria-label="近 16 周的手填发布记录">${heat.map((n, i) => `<button data-do="heat:${i}" data-n="${n}" data-cell="${i}" class="cell" tabindex="${i === 110 ? 0 : -1}" aria-label="${heatHint(i)}"></button>`).join("")}</div></div><div class="spread"><span id="heatHint" class="cal-info">近 16 周 · 仅含手填复盘</span><span class="legend row">少${[0, 1, 2, 3, 4].map((n) => `<i class="cell" data-n="${n}"></i>`).join("")}多</span></div></section>`;
}
function home() {
  return `<main class="shell home ${s.store ? "store-home" : ""}">${s.store ? "" : taskCards()}${library()}${recent()}<aside class="side">${planCard()}${pendingCard()}${s.blank ? "" : heatmap()}</aside></main>`;
}

const switchBtn = (label, checked) =>
  `<button type="button" role="switch" data-do="toggle" class="toggle" aria-label="${label}" aria-checked="${checked}"></button>`;
const field = (label, value, extra = "") =>
  `<label class="formlabel">${label}<input class="textinput" value="${esc(value)}" ${extra}></label>`;
const paneTabs = (key, tabs, current) => `<div class="small-only">${seg(key, tabs, current)}</div>`;
const hide = (flag) => (flag ? "hidden-pane" : "");
const recordLine = (title, note, tag, action, avatar = "") =>
  `<div class="result">${avatar}<div class="grow"><b class="lead cut">${title}</b><small>${note}</small></div>${tag}${action}</div>`;
function taskPage() {
  const batch = s.page === "batch",
    amount = s.blank ? 0 : 18;
  const subs = batch ? ["全部", "成功", "待处理", "跳过", "失败"] : ["全部", "可点赞", "跳过"];
  const config = batch
    ? `${title("今日采集", pill(s.running ? "采集中" : "未运行", s.running ? "info" : ""))}<div class="count">${amount} <small> / 30 条</small></div><div class="track"><i style="width:${(amount / 30) * 100}%"></i></div><div class="optionrow"><span class="grow">定时采集</span><small>每天 10:00</small>${switchBtn("定时采集", false)}</div><div class="optionrow"><span class="grow">后台采集</span>${switchBtn("后台采集", true)}</div>`
    : `${title("默认规则", pill("已保存在本机"))}${field("关键词", "海边、灯塔、独立书店")}${field("排除词", "广告、抽奖")}${field("每个平台的点赞上限", "5 条 / 次")}<p class="note">小红书匹配标题，Instagram 匹配作者配文和话题。</p>`;
  const active = batch ? ["xhs", "instagram", "x", "facebook"] : ["xhs", "instagram"];
  const rows = active
    .map(
      (id, i) =>
        `<div class="optionrow">${site(id)}<div class="grow"><h3>${sites[id]}</h3><small>${batch ? ["关键词 · 仅入库", "首页推荐 · 推草稿", "关键词 · 仅入库", "首页推荐"][i] : ["使用默认规则", "已单独设置"][i]}</small></div>${batch && i < 3 ? `<small>${s.blank ? 0 : [8, 6, 4][i]} / 10</small>` : ""}${tool("rule:" + id, "gear", "设置" + sites[id] + "规则")}${switchBtn("启用" + sites[id], i < 3)}</div>`,
    )
    .join("");
  const results = materials
    .map((r, i) => {
      const status = batch
        ? ["已入库", "待分享", "已存草稿", "跳过", "已入库", "待核实"][i]
        : ["可点赞", "可点赞", "跳过", "可点赞", "跳过", "可点赞"][i];
      const key = ["待分享", "待核实"].includes(status)
        ? "待处理"
        : batch && status !== "跳过"
          ? "成功"
          : status;
      if (!["全部", key].includes(s.filter)) return "";
      const note = batch
        ? [
            "仅存素材",
            "Instagram 需手动分享",
            "公众号草稿已保存",
            "此前已采集",
            "仅存素材",
            "请检查 X 已发布和草稿记录",
          ][i]
        : ["匹配「灯塔」", "匹配「海边」", "含排除词「抽奖」", "匹配「海边」", "已经点赞", "匹配「灯塔」"][i];
      return recordLine(
        r[1],
        `${i % 2 ? "Instagram" : "小红书"} · ${note}`,
        pill(status, key === "待处理" ? "warn" : key === "跳过" ? "" : "good"),
        batch && key !== "跳过"
          ? btn(
              key === "待处理" ? "go:history" : "doc:collect:" + i,
              key === "待处理" ? "查看回执" : "查看素材",
              "btn",
            )
          : "",
        img(i),
      );
    })
    .join("");
  return `<main class="shell wide workspace taskpage">${paneTabs("task", ["配置", "结果"], s.task)}<section class="box ${hide(s.task === "结果")}">${config}<div class="divider"></div>${title(batch ? "采集平台" : "运营平台", `<small>${batch ? "已开启 3 / 8" : "已开启 2 / 2"}</small>`)}${rows}${batch ? btn("platforms", "其他 4 个平台" + icon("down"), "more small-svg") : ""}</section>
 <section class="box ${hide(s.task === "配置")}"><div class="paneltop"><h2>${batch ? "采集结果" : "运行结果"}</h2>${seg("filter", subs, s.filter)}</div>
 ${batch ? `<div class="banner info">${s.running ? "正在采集 · 今日 18 / 30 条，可随时停止" : "每日目标按成功入库的素材计数。推送结果单独列出。"}</div>` : `<div class="banner info">${s.preview ? "预览中 · 4 条匹配。确认前不会点赞。" : "仅预览可查看匹配结果，执行前会再次确认平台和数量。"}</div>`}
 ${s.blank && !s.running && !s.preview ? empty("还没有本轮结果") : results || empty("没有符合条件的结果")}
 <p class="note">${batch ? "采集结束后可在素材库继续整理。" : "运行结果仅保留在当前页面。"}</p></section></main>`;
}
function collectPage() {
  const r = materials[s.material];
  const list = materials
    .map((v, i) =>
      s.favorite && !s.starred.has(i)
        ? ""
        : btn(
            "material:" + i,
            `${s.multi ? icon(s.selected.has(i) ? "check" : "plusbox") : ""}${img(v[4])}<span class="grow"><b class="cut lead">${v[1]}</b><small class="cut">${v[3]}</small></span>${s.starred.has(i) ? icon("star") : ""}`,
            "docrow " + ((s.multi ? s.selected.has(i) : s.material === i) ? "active" : ""),
          ),
    )
    .join("");
  const toolbar = `<div class="cluster">${btn("favorite", icon("star") + "收藏", "chip small-svg " + (s.favorite ? "current" : ""))}${btn("filters", icon("filter") + "筛选", "chip small-svg")}${btn("groups", "管理合集", "chip")}</div>`;
  const selectbar = s.multi
    ? `<div class="cluster">${pill(`已选 ${s.selected.size}`)}${btn("groups", "加入合集", "chip current")}${btn("compose", "合成长文", "chip current")}</div>`
    : "";
  const actions =
    btn("convert:long", "转成长文", "btn") +
    btn("convert:photo", "转成图文", "btn") +
    tool("newplan", "plan", "加入计划") +
    tool("toggleStar", "star", s.starred.has(s.material) ? "取消收藏" : "收藏") +
    drop(
      "materialtools",
      icon("more"),
      ["加入合集", "复制来源链接", ...(s.store ? [] : ["下载图片"]), "移入最近删除"]
        .map((k) => option("tip:" + k, k))
        .join(""),
      "icon moredots",
      "更多素材操作",
      true,
    );
  return `<main class="shell wide workspace collect">${paneTabs("side", ["列表", "详情"], s.side)}<section class="box listbox library-panel ${hide(s.side === "详情")}">${title("素材库", btn("multi", s.multi ? "完成" : "多选", "btn"))}<input type="search" id="search" class="formfield" placeholder="搜索标题或作者" aria-label="搜索标题或作者">${toolbar}${selectbar}<div id="items">${s.blank ? empty("在顶栏粘贴链接开始采集") : list || empty("暂无收藏")}</div><div class="divider"></div>${btn("trash", "最近删除", "text muted")}</section><section class="box ${hide(s.side === "列表")}">${s.blank ? empty("还没有素材", btn("paste", "采集链接", "primary")) : `<div class="content-title">${r[1]}</div><div class="row note">${site(["xhs", "instagram", "wechat"][s.material % 3])}${r[3]} · 海岸手记 · ${r[2]}</div><div class="cluster">${actions}</div><div class="divider"></div><div class="spread"><span class="label">使用记录</span>${link("go:history", "已转稿 2 篇 · 1 项待处理")}</div><div class="strip">${[0, 1, 2, 3].map((i) => img(i + s.material, "cover")).join("")}</div><p class="copy">沿着海岸散步，在落日前走到旧灯塔。码头最后一班渡船刚开，海面慢慢转成深蓝色。</p>`}</section></main>`;
}
function editorPage() {
  const video = s.page === "video",
    photo = s.page === "photo";
  const current = docs[s.doc];
  const name = s.blank || s.fresh ? "" : s.converted || current[1];
  const list = `<section class="box listbox doclist ${hide(s.side !== "列表")} ${s.side === "列表" ? "small-active" : ""}">${title(labels[s.page], tool("fresh:" + s.page, "plus", "新建" + labels[s.page]))}${s.blank ? empty("还没有文稿") : docs.map((d, i) => (d[0] === s.page ? btn("doc:" + s.page + ":" + i, `<div class="grow"><b class="cut lead">${d[1]}</b><small>${d[2]}</small></div>`, "docrow " + (s.doc === i ? "active" : " ")) : "")).join("")}</section>`;
  const text = !name
    ? ""
    : photo
      ? "从傍晚走到蓝调时刻，我拍下了旧港的十二种颜色。"
      : video
        ? "三十秒，听一听旧港的潮声。"
        : "## 傍晚的旧港\n\n从老街尽头往下走，先看到的是海风推着的芦苇。\n\n再往前，码头的灯刚亮，渡船缓缓离开。每年到了冬天，我总想沿着这条海岸走一次。";
  const edit = `<section class="box ${video ? "" : hide(s.side !== "编辑")}"><input class="docfield" aria-label="标题" placeholder="写下标题" value="${esc(name)}">${photo ? `<div class="spread note">图片与顺序${btn("tip:加图片", icon("plus") + "加图片", "btn")}</div>${name ? `<div class="strip">${[1, 2, 0, 3].map((i) => img(i, "cover")).join("")}</div>` : ""}` : video ? '<div class="divider"></div><h3>视频简介</h3>' : '<div class="format" aria-label="排版工具示意"><span>H₂</span><span>B</span><span><em>I</em></span><span><u>U</u></span><span>' + icon("link") + "</span><span>" + icon("list") + '</span><span>“ ”</span><span class="grow"></span><small>Markdown</small></div>'}<textarea aria-label="正文" class="copy" placeholder="输入内容…">${text}</textarea><div class="spread"><small>手动编辑</small>${btn("push", "查看平台预览" + icon("right"), "text small-svg")}</div></section>`;
  const preview = `<section class="box preview ${hide(s.side !== "预览")}">${title("预览", pill(photo ? "图文" : "长文"))}<article class="paper"><h2>${esc(name) || "未命名"}</h2>${name && photo ? img(1, "cover") : name ? "<h3>傍晚的旧港</h3>" : ""}<p>${text
    .split("\n\n")
    .slice(photo ? 0 : 1)
    .join("<br><br>")}</p>${name && !photo ? img(0, "cover") : ""}</article></section>`;
  const clip = `<section class="box">${title("视频文件", btn("tip:选择视频", name ? "更换视频" : "选择视频", "btn"))}${name ? `<div class="clip">${img(0, "cover")}<span class="play">${icon("play")}</span></div><p class="note">海风.mp4 · 00:30 · 1080p</p>` : empty("请先选择一个视频文件")}<small>本机保留一份视频草稿，换文件前会提示确认。</small></section>`;
  return `<main class="shell wide workspace editor ${video ? "video" : ""}">${video ? clip : paneTabs("side", ["列表", "编辑", "预览"], s.side) + list}${edit}${video ? "" : preview}</main>`;
}
function planPage() {
  const review = s.plan === "复盘";
  const week = weekArray(s.week);
  const relevant = schedules()
    .filter((r) => (s.showAll ? week.includes(r[0]) : r[0] === s.day))
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  const list = relevant
    .map((row) =>
      recordLine(
        esc(row[2]),
        `${dateText(row[0])} ${row[1]} · ${sites[row[3]]} · ${labels[row[4]]}`,
        pill(row[5] ? "已处理" : "未到期", row[5] ? "good" : "info"),
        btn("slot:" + schedule.indexOf(row), "查看日程", "btn step-btn"),
        art(row[4]),
      ),
    )
    .join("");
  const cal = `<div class="paneltop"><b class="calendar-label">${dateText(week[0])} 至 ${dateText(week[6])}</b><div class="row">${tool("week:-1", "back", "上周")}${btn("day:0", "今天", "btn")}${tool("week:1", "right", "下周")}</div></div>${weekStrip(true)}<div class="spread"><h3>${s.showAll ? "整周" : dateText(s.day)} · ${relevant.length} 项</h3>${btn("scope", s.showAll ? "查看当天" : "查看整周", "text")}</div>${list || empty("这一天还没有日程", btn("newplan", "添加日程", "btn"))}<p class="note">按本地时间提醒。浏览器关闭期间错过的日程会保留，提醒不会触发发布。</p>`;
  const rows = s.review == null ? 3 : heat[s.review];
  const recap = `<div class="paneltop"><b class="calendar-label">${s.review == null ? "最近发布" : dateText(s.review - 111)} · ${s.blank ? 0 : rows} 项复盘</b><div class="cluster">${s.review !== null ? btn("review", "查看最近", "btn") : ""}${seg("period", ["24 小时", "7 天"], s.period || "24 小时")}</div></div><p class="note">按手填的实际发布时间统计。空白不计入均值，0 计入均值。</p>${
    !s.blank && rows
      ? docs
          .slice(0, rows)
          .map((d, i) =>
            recordLine(
              d[1],
              `${["微信公众号", "小红书", "YouTube", "知乎"][i]} · ${d[0] === "video" ? "播放" : "阅读"} ${[256, 480, 133, 225][i] * (s.period === "7 天" ? 3 : 1)} · 点赞 ${[21, 0, 12, 13][i]} · 收藏 暂无数据`,
              pill("手填"),
              btn("log", "编辑复盘", "btn"),
              art(d[0]),
            ),
          )
          .join("")
      : empty("当天还没有复盘记录")
  }`;
  return `<main class="shell box full"><div class="paneltop">${seg("plan", ["周日历", "复盘"], s.plan)}${btn("go:history", "推送记录" + icon("right"), "text small-svg")}</div>${review ? (!s.blank ? `<div class="review-heat">${heatmap()}</div>` : "") + recap : cal}</main>`;
}
function historyPage() {
  const list = s.blank
    ? ""
    : receipts
        .map(([id, name, status, help], i) => {
          if (
            (s.history === "待处理" && (i > 1 || s.handled.has(i))) ||
            (s.history === "已处理" && !s.handled.has(i))
          )
            return "";
          return recordLine(
            name,
            sites[id] + " · " + help,
            pill(status, i <= 1 ? "warn" : "good"),
            btn("receipt:" + i, i <= 1 ? "查看待办" : "查看回执", "btn step-btn"),
            site(id),
          );
        })
        .join("");
  return `<main class="shell box full"><div class="paneltop">${seg("history", ["待处理", "已处理", "全部"], s.history)}<small>本机最近 60 条推送记录</small></div>${list || empty("这个列表暂时没有记录", btn("history:全部", "查看全部记录", "btn"))}<p class="note">标为已处理只收起提醒。遇到结果不明的平台，请先核对作品和草稿。</p></main>`;
}

const prefExplanation = {
  排版主题: "选择微信公众号与掘金的文章样式，预览保留纸面配色。",
  图片引用格式: "选择在 Markdown 中插入图片时使用的引用格式。",
  编辑器语法: "查看 Markdown、斜杠菜单与快捷键。",
  平台账号: "检查浏览器中各平台的登录状态。",
  页面采集按钮: "选择需要在网页上显示采集入口的平台。",
  开头结尾: "给长文、图文、视频设置固定文案，推送前可预览。",
  自动发布: "默认关闭。仅在用户单独开启并核对平台后生效。",
  "AI 配置": "可选。未配置时，手动编辑、推送、安排日程和复盘均可使用。",
  "Agent 连接": "默认关闭，仅在开发者版中提供。",
  备份与恢复: "导出本地文稿、素材、内容计划和设置，导入前可核对变更。",
  清理: "按类型查看空间并确认清理范围。",
  关于与支持: "版本、使用帮助、隐私说明及反馈入口。",
};
function settingsPage() {
  const groups = Object.entries(prefs)
    .map(
      ([name, list]) =>
        `<div class="group-name">${name}</div>` +
        list
          .filter((v) => !s.store || v !== "Agent 连接")
          .map((v) => btn("pref:" + v, v, "pref " + (s.settings === v ? "active" : "")))
          .join(""),
    )
    .join("");
  const appearance = `<p class="note">所有已打开的墨川页面同步切换。长文纸面和平台预览保留自己的配色。</p><div class="prefgrid">${Object.keys(
    nameOf,
  )
    .map((id) =>
      btn(
        "mode:" + id,
        `<div class="sample ${id}"><i></i><i></i></div><span class="row">${icon(id)}${nameOf[id]}</span>`,
        id === s.dark ? "active" : "",
      ),
    )
    .join("")}</div>`;
  return `<main class="shell workspace settings">${paneTabs("side", ["分类", "设置项"], s.side)}<nav class="listbox box ${hide(s.side !== "分类")}">${groups}</nav><section class="box ${hide(s.side === "分类")}"><h2>${s.settings}</h2>${s.settings === "界面主题" ? appearance : `<p class="note">${prefExplanation[s.settings]}</p><div class="divider"></div><small>此页演示设置分类，具体配置沿用现有表单。</small>`}</section></main>`;
}
function popup() {
  return `<main class="popup"><div class="spread">${btn("go:home", '<span class="logo"></span>墨川', "brand")}${tool("go:settings", "gear", "设置")}</div><div class="row" style="margin:22px 0 14px">${site("xhs")}<span class="lead cut">旧港漫游指南 · 小红书</span></div>${btn("clip", "采集本页", "primary")}<div class="row"><input class="formfield" aria-label="帖子链接" placeholder="粘贴链接或分享文案">${btn("clip", "采集", "btn")}</div>${s.store ? '<label class="micro"><input type="checkbox"> 本次同时保存我有权使用的媒体</label>' : `<div class="pop-tasks">${dev.map((k) => btn("go:" + k, art(k) + labels[k] + icon("arrow"), "small-svg")).join("")}</div>`}<nav class="library">${content.map((k, i) => btn((i === 1 || i === 2 ? "fresh:" : "go:") + k, art(k) + `<b>${["素材库", "写长文", "发图文", "视频"][i]}</b>`)).join("")}</nav><div class="spread quick">${btn("go:plan", icon("plan") + "内容计划", "text muted")}${link("go:history", pending() ? "待处理 " + pending() + " 项" : "推送记录")}</div></main>`;
}
function render() {
  document.documentElement.classList.toggle(
    "dark",
    s.dark === "moon" || (s.dark === "system" && matchMedia("(prefers-color-scheme:dark)").matches),
  );
  document.documentElement.classList.toggle("store", s.store);
  const page = {
    home,
    batch: taskPage,
    operations: taskPage,
    collect: collectPage,
    long: editorPage,
    photo: editorPage,
    video: editorPage,
    plan: planPage,
    history: historyPage,
    settings: settingsPage,
    popup,
  }[s.page];
  root.innerHTML = (s.page === "popup" ? "" : header()) + page();
  document.title = "墨川 · " + labels[s.page] + " · 布局原型";
  demo.innerHTML = `<div class="demo-wrap"><small>交互原型 · 示例数据 · 不执行真实操作</small><div class="cluster">${btn("go:home", "首页", "chip")}${btn("go:popup", "工具栏弹窗", "chip")}${btn("edition", s.store ? "切换开发者版" : "切换商店版", "chip current")}${btn("blank", s.blank ? "返回日常视图" : "首次使用", "chip")}${btn("mode:" + (s.dark === "moon" ? "sun" : "moon"), s.dark === "moon" ? "浅色" : "深色", "chip")}${btn("reset", "重置示例", "chip")}</div></div>`;
}
function go(page) {
  if (dialog.open) dialog.close();
  if (page === "settings" && s.page !== "settings") s.returnPage = s.page;
  s.page = s.store && dev.includes(page) ? "home" : page;
  Object.assign(s, {
    side: page === "collect" ? "列表" : page === "settings" ? "分类" : "编辑",
    task: "配置",
    filter: "全部",
    plan: "周日历",
    history: pending() ? "待处理" : "全部",
    review: null,
    showAll: false,
    multi: false,
    selected: new Set(),
    fresh: false,
    converted: "",
    custom: false,
  });
  if (["long", "photo", "video"].includes(page)) s.doc = docs.findIndex((r) => r[0] === page);
  if (page === "home") {
    s.day = 0;
    s.week = 0;
  }
  render();
  scrollTo(0, 0);
}
function modal(name, body, action = "", label = "完成", extra = "") {
  dialog.innerHTML = `<div class="spread"><h2 id="dialog-title">${name}</h2>${tool("close", "close", "关闭")}</div>${body}<div class="foot">${extra}${btn("close", action ? "取消" : "关闭", "btn")}${action ? btn(action, label, "primary") : ""}</div>`;
  if (!dialog.open) dialog.showModal();
}
function showPush() {
  const ids =
    s.page === "long"
      ? ["wechat", "zhihu", "juejin"]
      : s.page === "video"
        ? ["xhs", "tiktok", "youtube"]
        : ["xhs", "instagram", "x"];
  const issues = s.page === "photo" ? ids.slice(1).filter((id) => !s.custom?.[id]).length : 0;
  const tip = issues ? `选中 3 个平台 · ${issues} 个需检查` : "选中 3 个平台 · 可查看各自的最终内容";
  const rows = ids
    .map((id, i) =>
      recordLine(
        sites[id],
        (id === "instagram" ? "手动分享" : "存草稿") +
          " · " +
          (s.custom?.[id]
            ? "已单独调整"
            : s.page === "photo" && i
              ? `保留前 ${i === 1 ? 10 : 4} 张图`
              : "跟随原稿"),
        "",
        btn("adjust:" + id, "单独调整", "btn"),
        site(id),
      ),
    )
    .join("");
  modal(
    "选择推送平台",
    `<div class="banner ${issues ? "warn" : "info"}">${tip}</div>` +
      rows +
      '<p class="note">本页为界面演示，确认后展示示例回执。</p>',
    "simulate",
    "模拟推送",
    btn("go:history", "推送记录", "text"),
  );
}
function showPlan() {
  const editorial = ["long", "photo", "video"].includes(s.page);
  const name = editorial
    ? document.querySelector(".docfield")?.value || docs[s.doc][1]
    : s.page === "collect"
      ? materials[s.material][1]
      : "";
  modal(
    "添加日程",
    `<p class="note">${name ? "已关联当前" + labels[s.page] + " · " : ""}本机提醒，不会自动发布。</p>${field("标题", name, 'name="title" placeholder="选择文稿或填写标题"')}<div class="fieldrow">${field("日期", date(s.day).toLocaleDateString("sv-SE"), 'type="date" name="date"')}${field("提醒时间", "18:00", 'type="time" name="time"')}</div><div class="cluster">${["wechat", "xhs", "instagram", "youtube"].map((k, i) => btn("target:" + k, sites[k], "chip" + (!i ? " current" : ""))).join("")}</div><p id="error" class="note"></p>`,
    "add",
    "保存日程",
  );
}
function previewReceipt(i) {
  const [id, name, status, help, kind] = receipts[i];
  modal(
    "推送回执",
    `<div class="row">${site(id)}${sites[id]}${pill(status, i < 2 ? "warn" : "good")}</div><h3 style="margin-top:18px">${name}</h3><p class="note">${help}</p>${i < 2 ? '<p class="note">收起提醒不会改变回执或解除重推限制。</p>' : ""}`,
    i < 2 ? "handle:" + i : "review",
    i < 2 ? (s.handled.has(i) ? "恢复提醒" : "标为已处理") : "查看复盘",
    btn("go:" + kind, "打开文稿", "btn"),
  );
}
function closeMenus() {
  for (const m of document.querySelectorAll(".menu:not([hidden])")) {
    m.hidden = true;
    m.previousElementSibling.setAttribute("aria-expanded", "false");
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (!b) {
    closeMenus();
    if (e.target === dialog) dialog.close();
    return;
  }
  const [action, key, idx] = b.dataset.do.split(":");
  if (action === "menu") {
    const m = document.getElementById(key),
      opening = m.hidden;
    closeMenus();
    if (opening) {
      m.hidden = false;
      b.setAttribute("aria-expanded", "true");
      (m.querySelector(".active") || m.querySelector("button")).focus({ preventScroll: true });
    }
    return;
  }
  closeMenus();
  switch (action) {
    case "go":
      return go(key);
    case "back":
      return go(s.returnPage);
    case "mode":
      s.dark = key;
      break;
    case "blank":
      s.blank = !s.blank;
      s.running = false;
      s.preview = false;
      return go("home");
    case "edition":
      s.store = !s.store;
      s.settings = "界面主题";
      return go(s.page === "popup" ? "popup" : "home");
    case "reset":
      return location.reload();
    case "close":
      return dialog.close();
    case "tab":
      s.tab = key;
      s.all = false;
      break;
    case "all":
      s.all = !s.all;
      break;
    case "review":
      go("plan");
      s.plan = "复盘";
      break;
    case "heat":
      go("plan");
      s.plan = "复盘";
      s.review = Number(key);
      break;
    case "day":
      s.day = Number(key);
      s.week = Math.ceil(s.day / 7);
      s.showAll = false;
      break;
    case "week":
      s.week += Number(key);
      s.day += Number(key) * 7;
      s.showAll = true;
      break;
    case "scope":
      s.showAll = !s.showAll;
      break;
    case "plan":
    case "side":
    case "task":
    case "filter":
    case "period":
    case "history":
      s[action] = key;
      break;
    case "doc":
      go(key);
      if (key === "collect") {
        s.material = Number(idx);
        s.side = "详情";
      } else s.doc = Number(idx);
      break;
    case "material":
      if (s.multi) {
        if (s.selected.has(+key)) s.selected.delete(+key);
        else s.selected.add(+key);
      } else {
        s.material = +key;
        s.side = "详情";
      }
      break;
    case "multi":
      s.multi = !s.multi;
      s.selected.clear();
      break;
    case "list":
      return modal(
        "文稿列表",
        docs.map((r, i) => (r[0] === s.page ? docrow(r, i) : "")).join(""),
        "fresh:" + s.page,
        "新建" + labels[s.page],
      );
    case "favorite":
      s.favorite = !s.favorite;
      break;
    case "toggleStar":
      if (s.starred.has(s.material)) s.starred.delete(s.material);
      else s.starred.add(s.material);
      break;
    case "filters":
      return modal(
        "筛选素材",
        ["来源平台", "合集", "内容类型", "使用情况"]
          .map(
            (v, i) =>
              `<div class="optionrow"><b class="grow">${v}</b><small>${["全部平台", "全部合集", "长文、图文、视频", "转稿与推送状态"][i]}</small>${icon("right")}</div>`,
          )
          .join(""),
      );
    case "groups":
      return modal(
        "管理合集",
        ["海岸线", "周末探店", "拍摄灵感"]
          .map((v) => `<div class="optionrow">${icon("folder")} ${v}</div>`)
          .join(""),
      );
    case "trash":
      return modal("最近删除", empty("这里展示保留期内的已删素材"));
    case "compose":
      if (s.selected.size < 2) return modal("合成长文", "<p>请选择至少两条素材。</p>");
      go("long");
      s.converted = "海岸线 · 选题提纲";
      break;
    case "convert":
      go(key);
      s.converted = materials[s.material][1];
      break;
    case "fresh":
      go(key);
      s.fresh = true;
      break;
    case "paste":
      return modal(
        "采集链接",
        field("帖子地址或分享文案", "https://example.org/port") +
          `<small>完成后返回素材列表，定位新条目。</small>`,
        "clip",
        "模拟入库",
      );
    case "clip":
      s.blank = false;
      go("collect");
      s.material = 0;
      s.side = "详情";
      break;
    case "run":
      s.running = !s.running;
      s.task = "结果";
      s.filter = "全部";
      break;
    case "toggle":
      b.setAttribute("aria-checked", b.getAttribute("aria-checked") !== "true");
      return;
    case "preview":
      s.preview = true;
      s.task = "结果";
      s.filter = "全部";
      break;
    case "op":
      return modal(
        "确认操作范围",
        "<p>小红书和 Instagram · " +
          (s.preview ? "当前预览中有 4 条匹配记录。" : "每个平台最多 5 条。") +
          '</p><p class="note">原型到此为止，不会登录或点赞。</p>',
      );
    case "rule":
      return modal(
        sites[key] + " · 单独设置",
        field("关键词", "海边，灯塔") +
          (s.page === "batch"
            ? field("每日目标", "10 条") + field("采集后", "只存素材库")
            : field("每次上限", "5 条")),
        "close",
        "完成",
      );
    case "platforms":
      return modal(
        "其他采集平台",
        ["Pinterest", "Threads", "抖音", "快手"]
          .map((n) => `<div class="optionrow"><b class="grow">${n}</b>${switchBtn(n, false)}</div>`)
          .join(""),
      );
    case "pref":
      s.settings = key;
      if (s.page !== "settings") go("settings");
      s.side = "设置项";
      break;
    case "tip":
      return modal(key, `<p class="note">${key}沿用现有流程。此处仅演示新版入口的位置。</p>`);
    case "push":
      return showPush();
    case "adjust":
      return modal(
        sites[key] + " · 单独调整",
        field(
          "标题",
          s.custom?.[key]?.title || document.querySelector(".docfield")?.value || docs[s.doc][1],
        ) +
          `<label>正文<textarea class="textinput" rows="3">${esc(s.custom?.[key]?.body ?? document.querySelector("textarea.copy").value)}</textarea></label>` +
          (s.page === "photo"
            ? `<small>图片顺序 · 首张为封面</small><div class="strip">${[0, 1, 2, 3].map((i) => btn("pick", img(i, "cover") + `<i>${i + 1}</i>`, "pick")).join("")}</div>`
            : "") +
          `<div class="banner info">保存只影响${sites[key]}，原稿保留。</div>`,
        "saveEdit:" + key,
        "保存调整",
        btn("push", "返回平台列表", "text"),
      );
    case "pick":
      b.classList.toggle("inactive");
      return;
    case "saveEdit":
      s.custom = {
        ...s.custom,
        [key]: { title: dialog.querySelector("input").value, body: dialog.querySelector("textarea").value },
      };
      return showPush();
    case "simulate": {
      const ids =
        s.page === "long"
          ? ["wechat", "zhihu", "juejin"]
          : s.page === "video"
            ? ["xhs", "tiktok", "youtube"]
            : ["xhs", "instagram", "x"];
      return modal(
        "推送结果",
        `<small>以下是模拟结果，未发送任何内容。</small>` +
          ids
            .map((id) =>
              recordLine(
                sites[id],
                esc(s.custom?.[id]?.title || document.querySelector(".docfield")?.value || docs[s.doc][1]),
                id === "x"
                  ? pill("待核实", "warn")
                  : id === "instagram"
                    ? pill("待分享", "warn")
                    : pill("已存草稿", "good"),
                "",
                site(id),
              ),
            )
            .join(""),
        "go:history",
        "查看推送记录",
      );
    }
    case "receipt":
      return previewReceipt(+key);
    case "handle":
      if (s.handled.has(+key)) s.handled.delete(+key);
      else s.handled.add(+key);
      dialog.close();
      break;
    case "newplan":
      return showPlan();
    case "target":
      dialog.querySelectorAll(".chip").forEach((el) => el.classList.toggle("current", el === b));
      return;
    case "add": {
      const value = (id) => dialog.querySelector(`[name=${id}]`).value.trim();
      const when = new Date(value("date") + "T12:00:00");
      if (!value("title") || !value("time") || !Number.isFinite(+when)) {
        dialog.querySelector("#error").textContent = "请填写标题和提醒时间。";
        return;
      }
      const day = Math.round((when - date(0)) / 86400000);
      schedule.push([
        day,
        value("time"),
        value("title"),
        dialog.querySelector(".current").dataset.do.split(":")[1],
        ["photo", "video", "long", "collect"].includes(s.page) ? s.page : "long",
        false,
      ]);
      s.blank = false;
      dialog.close();
      if (s.page !== "home" || day > 0 || day < -6) go("plan");
      s.day = day;
      s.week = Math.ceil(day / 7);
      s.showAll = false;
      break;
    }
    case "slot": {
      const r = schedule[key];
      return modal(
        esc(r[2]),
        `<div class="row">${site(r[3])}${sites[r[3]]} · ${dateText(r[0])} ${r[1]}</div><p class="note">提醒和实际推送分开记录。可在编辑器核对内容，或在发布后登记数据。</p>`,
        "done:" + key,
        r[5] ? "恢复提醒" : "标为已处理",
        btn("go:" + r[4], "打开" + labels[r[4]], "btn") + btn("log", "记复盘", "btn"),
      );
    }
    case "done":
      schedule[key][5] = !schedule[key][5];
      dialog.close();
      break;
    case "log":
      return modal(
        "记录复盘",
        field("实际发布时间", "2026-12-19T16:00", 'type="datetime-local"') +
          field("公开链接（选填）", "") +
          `<div class="fieldrow">${field("24 小时阅读量", "0")}${field("7 天阅读量", "", 'placeholder="未填"')}</div><small>表单布局示例，不写入本地数据库。</small>`,
        "review",
        "查看复盘",
      );
  }
  render();
});
document.addEventListener("input", (e) => {
  if (e.target.id === "search")
    document
      .querySelectorAll("#items button")
      .forEach((el) => (el.style.display = el.textContent.includes(e.target.value) ? "" : "none"));
});
function describeHeat(e) {
  const id = e.target.dataset?.cell;
  if (id !== undefined) document.getElementById("heatHint").textContent = heatHint(+id);
}
document.addEventListener("mouseover", describeHeat);
document.addEventListener("focusin", describeHeat);
document.addEventListener("keydown", (e) => {
  const menu = document.querySelector(".menu:not([hidden])");
  if (menu) {
    if (e.key === "Escape" || e.key === "Tab") {
      closeMenus();
      menu.previousElementSibling.focus();
      return;
    }
    const list = [...menu.children].filter((el) => el.tagName === "BUTTON"),
      index = list.indexOf(document.activeElement);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      list[
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? list.length - 1
            : (index + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length
      ].focus();
    }
  }
  const n = e.target.dataset?.cell,
    delta = { ArrowUp: -1, ArrowDown: 1, ArrowRight: 7, ArrowLeft: -7 }[e.key];
  if (n !== undefined && delta) {
    e.preventDefault();
    const next = document.querySelector(`[data-cell="${+n + delta}"]`);
    if (next) {
      e.target.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  }
});
matchMedia("(prefers-color-scheme:dark)").addEventListener("change", () => {
  if (s.dark === "system") render();
});
const initialPage = location.hash.slice(1);
if (initialPage === "store") s.store = true;
if (initialPage === "blank") s.blank = true;
go(Object.hasOwn(labels, initialPage) ? initialPage : "home");
