/** 墨川 — 推送任务的共享逻辑（后台与界面共用） */

export const STAGE_LABEL = {
  open: "打开页面",
  title: "填写标题",
  text: "正文",
  paste: "粘贴正文",
  image: "图片",
  video: "视频",
  topic: "话题",
  tags: "添加标签",
  writing: "写入正文",
  save: "保存草稿",
  publish: "发布"
};

export function labelFor(info) {
  if (!info) return "处理中";
  switch (info.stage) {
    case "title":
      return "填写标题";
    case "text":
      return info.total ? `正文 ${info.current}/${info.total}` : "填写正文";
    case "image":
      return info.total ? `图片 ${info.current}/${info.total}` : "上传图片";
    case "topic":
      return info.total ? `话题 ${info.current}/${info.total}` : "添加话题";
    case "paste":
      return "粘贴正文";
    case "writing":
      return "写入正文";
    case "tags":
      return "添加标签";
    case "video":
      return typeof info.ratio === "number" && info.ratio > 0 ? `上传视频 ${Math.round(Math.min(1, info.ratio) * 100)}%` : info.text || "上传视频";
    case "save":
      return "保存草稿";
    case "publish":
      return "发布";
    default:
      return info.text || "处理中";
  }
}

export function fractionFor(info) {
  if (!info) return 0;
  // 适配器给了「整篇进度」就照它来：图文交替的平台按阶段算会来回跳
  if (typeof info.ratio === "number" && info.ratio >= 0) {
    return Math.max(0.05, Math.min(0.85, 0.05 + 0.8 * Math.min(1, info.ratio)));
  }
  const total = info.total || 1;
  const ratio = Math.max(0, Math.min(1, (info.current || 0) / total));
  switch (info.stage) {
    case "title":
      return 0.08;
    case "text":
      return 0.12 + 0.3 * ratio;
    case "paste":
      return 0.3;
    case "image":
      return 0.35 + 0.55 * ratio;
    case "topic":
      return 0.78 + 0.12 * ratio;
    case "writing":
      return 0.9;
    case "tags":
      return 0.93;
    case "video":
      return 0.2;
    case "save":
      return 0.96;
    case "publish":
      return 0.98;
    default:
      return 0.1;
  }
}

export function jobFraction(job) {
  if (!job || !job.platforms || !job.platforms.length) return 0;
  const total = job.platforms.length;
  const finished = job.platforms.filter((p) => p.status === "done" || p.status === "error").length;
  const running = job.platforms.find((p) => p.status === "running");
  return Math.min(1, (finished + (running ? running.fraction || 0 : 0)) / total);
}

/**
 * 界面上的进度只许往前走。
 * 消息可能乱序到达（切回窗口时一次涌进来好几条旧快照），
 * 直接渲染会让进度条往回缩再弹回来。
 */
export function createFractionTracker() {
  let jobId = null;
  let max = 0;
  return (job) => {
    if (!job) return 0;
    if (job.id !== jobId) {
      jobId = job.id;
      max = 0;
    }
    max = Math.max(max, jobFraction(job));
    return max;
  };
}

/* ------------------------------------------------------------------ */
/* 推送回执：job.platforms[] 里每一项的结果字段                          */
/*                                                                     */
/* 后台在每个平台跑完后写入（见 background.js runJob）：                 */
/*   clicked        string[]  适配器实际点过的按钮文案（只记「保存类」，  */
/*                            例如「保存为草稿」「确定（保存提示）」）     */
/*   autoSaved      boolean   没点任何按钮，靠平台自己自动存草稿          */
/*   waiting        boolean   停在最终提交前（Instagram / Facebook 发布按钮前、博客园编辑页） */
/*   waitingStage   "editor"  内容只填进编辑页，尚需用户保存或发布        */
/*   saved          boolean   明确保存 / 未保存，缺失表示没有这项回执      */
/*   needsInfo      boolean   需在平台补信息或手动保存                   */
/*   uncertain      boolean   提交结果不明，核实前不重推                 */
/*   adapterVersion number    页面适配器版本（MAIN world 才读得到，靠结果带回） */
/*   warning        string    保存时平台弹出的提示（可能为空）            */
/*   loginRequired  boolean   适配器认出「被踢到登录页 / 卡在安全验证」    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 任务与平台的状态字段（background.js startJob / runJob / cancelJob）   */
/*                                                                     */
/* job.doc        { id, kind: "article"|"photo"|"video"|"", title }     */
/* job.retryOf    只重试部分平台时，指向上一个任务的 id（否则 null）     */
/* job.status     running / done / stopped / error                       */
/* p.status       queued / running / done / error                        */
/*   - 任务 stopped 时还是 queued 的平台 = 没开始（label「未开始」）       */
/* p.carried      true：重试时从上一个任务原样带过来的结果，本次没推      */
/* p.aborted      true：被停止 / 超时叫停，不能据此断言没有提交           */
/* p.interrupted  true：后台被回收时正推到一半，可能已部分写入，没有重推  */
/* p.tabId        这个平台用的标签页；p.attempt 第几次推（同一任务内）    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 推送结局：面板底栏、悬浮按钮、工具栏角标、标签页标题、读屏播报共用（UI-70） */
/*                                                                     */
/* 以前四处各算各的：用户点了停止，悬浮按钮把「已取消」也算成失败亮红点，      */
/* 角标和标题却是 ✓；Instagram / Facebook 还等着用户去分享，悬浮按钮和角标   */
/* 是绿色「成功」，用户可能就把那个标签页关了。                             */
/* ------------------------------------------------------------------ */

// 旧记录没存结构化标记。只匹配原来丢回执、提交后超时的提示，不能把普通上传失败也拦住。
const LOST_RECEIPT = /未收到(?:发布|保存|推送)?回执|回执(?:丢失|超时)|适配器没有返回结果|页面脚本没有响应|页面脚本\s*5\s*分钟没有动静|页面超过\s*10\s*分钟没有任何进展|点了发布，但(?:没看到|页面没有反应)|已点发布，但未确认|没确认到草稿保存成功|(?:发布|保存|提交)后超时/;

export function isUncertain(p) {
  if (!p || p.status === "running") return false;
  if (p.uncertain || p.interrupted || p.timeout || p.label === "结果待核实") return true;
  if (p.status === "error") {
    const message = p.message || p.autoPublishError || "";
    return LOST_RECEIPT.test(message) || (["save", "publish"].includes(p.stage) && /超时|失联|未确认|没有响应/.test(message));
  }
  return !!p.status && p.status !== "queued" && p.status !== "done";
}

/** 已经进入提交阶段才叫停时，任务已停止，但该平台仍需核实。 */
export function isUserStopped(p) {
  return !!p && p.status === "error" && !isUncertain(p) && (p.label === "已取消" || p.label === "已停止");
}

/** 填好了但停在最终提交前、等用户自己去点保存/分享的平台（Instagram / Facebook 没有草稿箱，博客园停在编辑页） */
export function isWaitingShare(p) {
  return !!p && p.status === "done" && !isUncertain(p) && !p.needsInfo &&
    (!!p.waiting || /^(已填好待分享|已填好待发布|已填好内容|停在发布前)$/.test(p.label));
}

/** 停在编辑页，老记录没有 waitingStage 字段时按平台 id 兜底。 */
export function isEditorFilled(p) {
  return isWaitingShare(p) && (p.waitingStage === "editor" || p.id === "cnblogs");
}

/**
 * status 管任务进度，只有结局为 done 才算成功（published 区分发布和草稿）。
 * @returns {"running"|"pending"|"done"|"waiting"|"needsInfo"|"uncertain"|"stopped"|"error"}
 */
export function platformOutcome(p) {
  if (!p) return "pending";
  if (p.status === "running") return "running";
  if (isUncertain(p)) return "uncertain";
  if (p.status === "queued") return "pending";
  if (isUserStopped(p)) return "stopped";
  if (p.needsInfo) return "needsInfo";
  if (p.status === "error") {
    if (p.label === "已中断" && /任务超时未继续|上一次没有跑完，已放弃/.test(p.message)) return "pending";
    return "error";
  }
  if (isWaitingShare(p)) return "waiting";
  if (p.status !== "done") return "uncertain";
  // 沸点直接发布时没有中间草稿（published=true, saved=false）。旧版公众号回执只保留了弹窗提示。
  if (p.published === true) return "done";
  if (p.saved === false || (p.saved == null && /^wechat(?:_photo|_video)?$/.test(p.id) && /保存时出现提示|请.{0,8}封面/.test(p.warning))) return "needsInfo";
  return "done";
}

/** 只有明确失败、确实没开始或提交前停止的平台能直接接着推。 */
export function canRetryPlatform(p) {
  return !!p && ["error", "stopped", "pending"].includes(platformOutcome(p));
}

function waitingAction(id) {
  if (id === "cnblogs") return "保存或发布";
  if (id === "youtube_video") return "确认设置";
  if (id === "bilibili_video") return "保存或投稿";
  return ["instagram", "instagram_video", "facebook"].includes(id) ? "分享" : "发布";
}

/** 实时状态、历史明细共用，避免旧的「已填入草稿」遮住新的待办。 */
export function platformResultLabel(p) {
  switch (platformOutcome(p)) {
    case "done": return p.published === true ? "已发布" : "已存草稿";
    case "waiting":
      if (p.saved || p.id === "youtube_video") return "草稿待确认";
      return isEditorFilled(p) ? "已填入，待保存" : `已填入，待${waitingAction(p.id)}`;
    case "needsInfo": return /(?:选择|上传|设置|添加|补|缺少)(?:视频)?封面|封面.{0,8}(?:必填|不能为空|未设置)/.test(p.warning || p.message) ? "需补封面" : "需补信息";
    case "uncertain": return "结果待核实";
    case "error": return "失败";
    case "stopped": return "已停止";
    case "running": return p.label || "处理中";
    default: return "未开始";
  }
}

/** 平台名列表：最多列 3 个，「知乎、掘金 等 5 个」 */
function nameList(ids, max = 3) {
  const names = ids.map((id) => platformName(id));
  if (names.length <= max) return names.join("、");
  return `${names.slice(0, max).join("、")} 等 ${names.length} 个`;
}

/** 角标配色：文字色每次都要一起设，别留着「有新版」红点的红字（UI-71） */
const BADGE = {
  ok: { text: "✓", color: "#0f7b6c", textColor: "#ffffff" },
  waiting: { text: "!", color: "#cb912f", textColor: "#1f1e1b" },
  partial: { text: "!", color: "#eb5757", textColor: "#ffffff" },
  error: { text: "!", color: "#eb5757", textColor: "#ffffff" },
  stopped: { text: "–", color: "#b3b1ab", textColor: "#1f1e1b" }
};

/**
 * 一次推送的结局摘要。纯函数，后台（service worker）和页面都能用。
 *
 * tone（颜色语义见 docs/UI-SPEC.md §5.5：蓝进行中、黄要你处理、红失败、绿完成、灰已停止）：
 *   running  还在推
 *   error    有失败、一个都没成（红）
 *   partial  有失败、也有成功的（红）
 *   waiting  有平台待确认、需补信息或结果待核实（黄）
 *   stopped  用户点了停止，其余没出错（灰）
 *   ok       全部已发布或存入草稿（绿）
 * 优先级：失败 > 待确认 > 已停止 > 成功。计数为 0 的项一律不写。
 *
 * @param {object} job  background.js 的任务对象（status / platforms[]）
 * @param {{ ids?: string[] }} [opts]  只统计这些平台（推送面板只看本页的平台）
 * @returns {{
 *   tone: "running"|"ok"|"waiting"|"stopped"|"error"|"partial",
 *   short: string,     // 悬浮按钮、标签页标题前缀
 *   long: string,      // 面板底栏、读屏播报：一两句完整的话
 *   counts: { done:number, published:number, drafts:number, waiting:number, needsInfo:number, uncertain:number, error:number, stopped:number, pending:number, running:number, total:number },
 *   stopped: boolean,  // 这次是不是用户停止的（tone 可能因为有失败而是 error / partial）
 *   ids: Record<string, string[]>,
 *   badge: { text:string, color:string, textColor:string } | null   // 工具栏角标建议（进行中为 null；已停止是灰色 –）
 * }}
 */
export function summarizeJob(job, opts = {}) {
  const only = opts && Array.isArray(opts.ids) ? opts.ids : null;
  const all = (job && Array.isArray(job.platforms) ? job.platforms : []).filter((p) => p && (!only || only.includes(p.id)));
  const ids = { done: [], published: [], drafts: [], waiting: [], needsInfo: [], uncertain: [], error: [], stopped: [], pending: [], running: [] };
  all.forEach((p) => {
    const outcome = platformOutcome(p);
    ids[outcome].push(p.id);
    if (outcome === "done") ids[p.published === true ? "published" : "drafts"].push(p.id);
  });
  const counts = Object.fromEntries(Object.entries(ids).map(([key, list]) => [key, list.length]));
  counts.total = all.length;
  const finished = counts.total - counts.pending - counts.running;
  const status = job && job.status;
  const userStopped = status === "stopped";

  if (!job) {
    return { tone: "ok", short: "", long: "", counts, stopped: false, ids, badge: null };
  }

  if (status === "running") {
    const at = Math.min(finished + 1, counts.total || 1);
    return {
      tone: "running",
      short: counts.total ? `推送中 ${finished} / ${counts.total}` : "推送中…",
      long: counts.total ? `正在推送第 ${at} / ${counts.total} 个平台` : "正在推送…",
      counts,
      stopped: false,
      ids,
      badge: null
    };
  }

  // 后台没拿到要推的内容：一个平台都没开始就结束了
  if (status === "error" && !finished) {
    return {
      tone: "error",
      short: "! 推送没开始",
      long: "推送没能开始：没拿到要推送的内容，请再推一次",
      counts,
      stopped: false,
      ids,
      badge: BADGE.error
    };
  }

  let tone;
  if (counts.error) tone = counts.done ? "partial" : "error";
  else if (counts.waiting || counts.needsInfo || counts.uncertain) tone = "waiting";
  else if (userStopped || counts.stopped || counts.pending) tone = "stopped";
  else tone = "ok";

  const actions = new Set(ids.waiting.map(waitingAction));
  const wait = actions.size === 1 ? waitingAction(ids.waiting[0]) : "确认";
  const bits = [], parts = [];
  const add = (key, label, detail = "") => {
    if (!counts[key]) return;
    bits.push(`${label} ${counts[key]}`);
    parts.push(detail || `${label} ${counts[key]} 个`);
  };
  if (userStopped && !counts.stopped) bits.push("已停止");
  add("uncertain", "结果待核实", `${counts.uncertain} 个结果待核实（${nameList(ids.uncertain)}）`);
  add("needsInfo", "需补信息");
  add("waiting", `待${wait}`, `${counts.waiting} 个待你去${wait}`);
  add("error", "失败", `失败 ${counts.error} 个（${nameList(ids.error)}）`);
  add("stopped", "已停止");
  add("pending", "未开始");
  add("published", "已发布");
  add("drafts", "已存草稿");
  const short = bits.join(" · ");
  const lead = userStopped ? "推送已停止" : tone === "ok" && counts.done ? "推送完成" : "推送结束";
  const long = [lead, parts.join("，")].filter(Boolean).join(" · ");

  return { tone, short, long, counts, stopped: userStopped, ids, badge: BADGE[tone] || null };
}

/** 任务是不是在推这篇文稿（docId 为空的旧任务一律算「不知道是哪篇」，返回 false） */
export function jobIsForDoc(job, docId, videoId = "") {
  return !!(job?.doc?.id && docId != null && String(job.doc.id) === String(docId) &&
    (!videoId || job.doc.videoId === videoId));
}

/** 面板里还值不值得显示（P1-12）：运行中，或结束 30 分钟内；更早的去「推送记录」里看 */
export const JOB_FRESH_MS = 30 * 60 * 1000;

export function isJobFresh(job, now = Date.now()) {
  if (!job) return false;
  if (job.status === "running") return true;
  return !!job.finishedAt && now - job.finishedAt < JOB_FRESH_MS;
}

/** 所有推送平台的显示名，结果页、诊断信息共用 */
export const PUSH_PLATFORM_NAMES = {
  wechat: "微信公众号",
  juejin: "稀土掘金",
  segmentfault: "思否",
  csdn: "CSDN",
  cnblogs: "博客园",
  cto51: "51CTO",
  zhihu: "知乎",
  toutiao: "头条号",
  smzdm: "什么值得买",
  xhs_article: "小红书写长文",
  wechat_photo: "公众号贴图",
  juejin_pin: "掘金沸点",
  xhs: "小红书",
  instagram: "Instagram",
  x: "X",
  facebook: "Facebook",
  reddit: "Reddit",
  watcha: "观猹",
  xhs_video: "小红书视频",
  wechat_video: "公众号视频",
  douyin_video: "抖音",
  bilibili_video: "B 站",
  tiktok_video: "TikTok",
  instagram_video: "Instagram Reels",
  youtube_video: "YouTube"
};

export function platformName(id) {
  return Object.hasOwn(PUSH_PLATFORM_NAMES, id) ? PUSH_PLATFORM_NAMES[id] : id;
}

/** 把适配器结果里的回执字段挑出来，后台写进 job.platforms[] 对应项 */
export function receiptFields(res) {
  const detail = (res && res.detail) || {};
  const saved = typeof detail.saved === "boolean" ? detail.saved : null;
  const waiting = detail.waiting === true;
  const published = detail.published === true;
  const needsInfo = detail.needsInfo === true || (!!res?.ok && saved === false && !waiting && !published);
  // 新回执至少要有一个明确的去向。旧历史没有 saved 字段，读取时另按旧状态兼容。
  const uncertain = !res || !!(res.uncertain || detail.uncertain || res.timeout) ||
    (res.ok === true && saved == null && !res.autoSaved && !waiting && !published && !needsInfo) ||
    (!res.ok && LOST_RECEIPT.test(res.error || detail.autoPublishError || ""));
  return {
    clicked: Array.isArray(res?.clicked) ? res.clicked.slice(0, 12).map((t) => String(t).slice(0, 80)) : null,
    autoSaved: !!(res && res.autoSaved),
    saved, published, waiting, uncertain,
    needsInfo: needsInfo && !uncertain,
    timeout: !!res?.timeout,
    autoPublishError: detail.autoPublishError ? String(detail.autoPublishError).slice(0, 200) : null,
    waitingStage: detail.waitingStage === "editor" ? "editor" : null,
    waitingLabel: waiting && detail.waitingLabel ? String(detail.waitingLabel).slice(0, 40) : null,
    adapterVersion: res && typeof res.adapterVersion === "number" ? res.adapterVersion : null,
    warning: detail.warning ? String(detail.warning).slice(0, 200) : null,
    // 适配器自己认出来「是被踢到登录页 / 卡在安全验证」：结果面板据此分组，
    // 别再靠正则猜 message（猜不中就会把没登录的人引去提 Issue）
    loginRequired: !!(res && res.loginRequired)
  };
}

/**
 * 一个平台的点击回执，一句话。
 * clicked 为 null 表示页面里跑的是旧版脚本，没带回执。
 */
export function receiptText(p) {
  if (!p) return "";
  const clicked = Array.isArray(p.clicked) ? p.clicked : null;
  const outcome = platformOutcome(p);
  if (!clicked) return p.status === "done" && outcome === "done" ? "页面脚本为旧版，没有带回点击记录" : "";
  if (outcome === "done" && p.published) {
    return `已发布${clicked.length ? `（点了${clicked.map((t) => `「${t}」`).join("")}）` : ""}`;
  }
  if (clicked.length) {
    const list = clicked.map((t) => `「${t}」`).join("");
    if (outcome === "waiting") return `只点了${list}，停在发布前一步`;
    // 什么值得买：先点入口打开编辑器，草稿由平台自动保存
    if (p.autoSaved && outcome === "done") return `只点了${list}，草稿由平台自动保存`;
    return `点了${list}`;
  }
  if (outcome === "waiting") {
    if (p.saved) return "草稿由平台自动保存，仍需确认设置";
    return isEditorFilled(p)
      ? "未点击任何保存或发布按钮，停在编辑页"
      : "未点击任何保存或发布按钮，停在发布前一步";
  }
  if (p.autoSaved && outcome === "done") return "未点击任何按钮（平台自动存草稿）";
  return "未点击任何按钮";
}
