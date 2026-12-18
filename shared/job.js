/** 墨川 — 推送任务的共享逻辑（后台与界面共用） */

export const STAGE_LABEL = {
  open: "打开页面",
  title: "填写标题",
  text: "正文",
  paste: "粘贴正文",
  image: "图片",
  video: "视频",
  topic: "话题",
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
/*   waitingStage   "editor"  停在编辑页（内容已填好，算成功，面板用绿色）；其余为 null */
/*   adapterVersion number    页面适配器版本（MAIN world 才读得到，靠结果带回） */
/*   warning        string    保存时平台弹出的提示（可能为空）            */
/*   loginRequired  boolean   适配器认出「被踢到登录页 / 卡在安全验证」    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 任务与平台的状态字段（background.js startJob / runJob / cancelJob）   */
/*                                                                     */
/* job.doc        { id, kind: "article"|"photo"|"", title }  推的是哪篇   */
/* job.retryOf    只重试部分平台时，指向上一个任务的 id（否则 null）     */
/* job.status     running / done / stopped / error                       */
/* p.status       queued / running / done / error                        */
/*   - 任务 stopped 时还是 queued 的平台 = 没开始（label「未开始」）       */
/* p.carried      true：重试时从上一个任务原样带过来的结果，本次没推      */
/* p.aborted      true：被停止 / 超时叫停，页面停在保存前                 */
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

/** 用户点「停止」时正在推的平台：后台标成 error + label「已停止」（旧记录里的「已取消」也认） */
export function isUserStopped(p) {
  return !!p && p.status === "error" && (p.label === "已取消" || p.label === "已停止");
}

/** 填好了但停在最终提交前、等用户自己去点保存/分享的平台（Instagram / Facebook 没有草稿箱，博客园停在编辑页） */
export function isWaitingShare(p) {
  return !!p && p.status === "done" && (!!p.waiting || p.label === "已填好待分享");
}

/**
 * 停在编辑页的那种：内容已经填进页面，只是没点保存（博客园）。
 * 面板和推送记录都按「填好了」算，用绿色；老记录没有 waitingStage 字段，按平台 id 兜一下。
 */
export function isEditorFilled(p) {
  if (!p || !p.waiting) return false;
  return p.waitingStage === "editor" || p.id === "cnblogs";
}

/**
 * 一个平台的结局归类：
 *   running 正在推 · pending 排队 / 没开始 · done 已填入草稿 · waiting 填好待确认 ·
 *   stopped 用户停止时正推到一半 · error 失败（含后台回收导致的「已中断」、看门狗叫停）
 * @returns {"running"|"pending"|"done"|"waiting"|"stopped"|"error"}
 */
export function platformOutcome(p) {
  if (!p) return "pending";
  if (p.status === "running") return "running";
  if (p.status === "queued") return "pending";
  if (p.status === "done") return isWaitingShare(p) ? "waiting" : "done";
  if (isUserStopped(p)) return "stopped";
  if (p.status === "error") return "error";
  return "pending";
}

/** 平台名列表：最多列 3 个，「知乎、掘金 等 5 个」 */
function nameList(ids, max = 3) {
  const names = ids.map((id) => platformName(id));
  if (names.length <= max) return names.join("、");
  return `${names.slice(0, max).join("、")} 等 ${names.length} 个`;
}

/** waiting 的平台要用户去做什么：博客园是保存/发布，Instagram/Facebook 是分享 */
function waitingAction(ids) {
  const hasCnb = ids.includes("cnblogs");
  const hasShare = ids.some((id) => id === "instagram" || id === "facebook");
  if (hasCnb && hasShare) return "保存 / 发布 / 分享";
  if (hasCnb) return "保存或发布";
  if (ids.includes("juejin_pin")) return hasShare ? "发布或分享" : "发布";
  return "分享";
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
 *   waiting  没有失败，但有平台填好了等你去确认（黄；别关那个标签页）
 *   stopped  用户点了停止，其余没出错（灰）
 *   ok       全部填入草稿（绿）
 * 优先级：失败 > 待确认 > 已停止 > 成功。计数为 0 的项一律不写。
 *
 * @param {object} job  background.js 的任务对象（status / platforms[]）
 * @param {{ ids?: string[] }} [opts]  只统计这些平台（推送面板只看本页的平台）
 * @returns {{
 *   tone: "running"|"ok"|"waiting"|"stopped"|"error"|"partial",
 *   short: string,     // 悬浮按钮、标签页标题前缀：「✓ 3」「! 1」「1 个待你去分享」「已停止 · 成功 1」「推送中 1 / 3」
 *   long: string,      // 面板底栏、读屏播报：一两句完整的话
 *   counts: { done:number, waiting:number, error:number, stopped:number, pending:number, running:number, total:number },
 *   stopped: boolean,  // 这次是不是用户停止的（tone 可能因为有失败而是 error / partial）
 *   ids: { done:string[], waiting:string[], error:string[], stopped:string[], pending:string[], running:string[] },
 *   badge: { text:string, color:string, textColor:string } | null   // 工具栏角标建议（进行中为 null；已停止是灰色 –）
 * }}
 */
export function summarizeJob(job, opts = {}) {
  const only = opts && Array.isArray(opts.ids) ? opts.ids : null;
  const all = (job && Array.isArray(job.platforms) ? job.platforms : []).filter((p) => p && (!only || only.includes(p.id)));
  const ids = { done: [], waiting: [], error: [], stopped: [], pending: [], running: [], published: [] };
  all.forEach((p) => {
    ids[platformOutcome(p)].push(p.id);
    if (p.status === "done" && p.published) ids.published.push(p.id);
  });
  const counts = {
    done: ids.done.length,
    waiting: ids.waiting.length,
    error: ids.error.length,
    stopped: ids.stopped.length,
    pending: ids.pending.length,
    running: ids.running.length,
    published: ids.published.length,
    total: all.length
  };
  const status = job && job.status;
  const userStopped = status === "stopped";

  if (!job) {
    return { tone: "ok", short: "", long: "", counts, stopped: false, ids, badge: null };
  }

  if (status === "running") {
    const finished = counts.done + counts.waiting + counts.error + counts.stopped;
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
  if (status === "error" && counts.done + counts.waiting + counts.error + counts.stopped === 0) {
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
  if (counts.error) tone = counts.done + counts.waiting ? "partial" : "error";
  else if (counts.waiting) tone = "waiting";
  else if (userStopped) tone = "stopped";
  else tone = "ok";

  // short：失败、待确认放前面
  const waitAction = waitingAction(ids.waiting);
  const bits = [];
  if (userStopped) {
    bits.push("已停止");
    if (counts.done) bits.push(`成功 ${counts.done}`);
    if (counts.error) bits.push(`失败 ${counts.error}`);
    if (counts.waiting) bits.push(`${counts.waiting} 个待你去${waitAction}`);
  } else {
    if (counts.error) bits.push(`! ${counts.error}`);
    if (counts.waiting) bits.push(`${counts.waiting} 个待你去${waitAction}`);
    if (counts.done) bits.push(`✓ ${counts.done}`);
  }
  const short = bits.join(" · ");

  // long：一句计数 + 要你做的事
  const parts = [];
  if (counts.done) parts.push(`成功 ${counts.done} 个`);
  if (counts.waiting) parts.push(`${counts.waiting} 个待你去${waitAction}`);
  if (counts.error) parts.push(`失败 ${counts.error} 个（${nameList(ids.error)}）`);
  if (counts.stopped) parts.push(`中途停下 ${counts.stopped} 个`);
  if (counts.pending) parts.push(`未开始 ${counts.pending} 个`);
  let long;
  if (tone === "ok") {
    if (!counts.done) long = "推送结束";
    else if (counts.published === counts.done) long = `推送完成：${counts.done} 个平台都已发布`;
    else if (counts.published) {
      long = `推送完成：${counts.done} 个平台，其中 ${counts.published} 个已发布，${counts.done - counts.published} 个已填入草稿`;
    } else long = `推送完成：${counts.done} 个平台都已填入草稿`;
  } else {
    long = `${userStopped ? "已停止" : "推送结束"}：${parts.join("，") || "没有推任何平台"}`;
  }

  return { tone, short, long, counts, stopped: userStopped, ids, badge: BADGE[tone] || null };
}

/** 任务是不是在推这篇文稿（docId 为空的旧任务一律算「不知道是哪篇」，返回 false） */
export function jobIsForDoc(job, docId) {
  return !!(job && job.doc && job.doc.id && docId != null && String(job.doc.id) === String(docId));
}

/** 面板里还值不值得显示（P1-12）：运行中，或结束 30 分钟内；更早的去「推送记录」里看 */
export const JOB_FRESH_MS = 30 * 60 * 1000;

export function isJobFresh(job, now = Date.now()) {
  if (!job) return false;
  if (job.status === "running") return true;
  return !!job.finishedAt && now - job.finishedAt < JOB_FRESH_MS;
}

/** 所有推送平台的显示名（长文 + 图文），结果页、诊断信息共用 */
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
  watcha: "观猹"
};

export function platformName(id) {
  return PUSH_PLATFORM_NAMES[id] || id;
}

/** 把适配器结果里的回执字段挑出来，后台写进 job.platforms[] 对应项 */
export function receiptFields(res) {
  const detail = (res && res.detail) || {};
  return {
    clicked: Array.isArray(res && res.clicked) ? res.clicked.map((t) => String(t)).slice(0, 12) : null,
    autoSaved: !!(res && res.autoSaved),
    waiting: !!detail.waiting,
    // 停在哪一步："editor" = 内容已填进编辑页（博客园，算填好了）；null = 停在最终发布按钮前（IG / FB）
    waitingStage: detail.waitingStage === "editor" ? "editor" : null,
    published: !!detail.published,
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
  if (!clicked) return p.status === "done" ? "页面脚本为旧版，没有带回点击记录" : "";
  if (p.published) {
    return `已发布${clicked.length ? `（点了${clicked.map((t) => `「${t}」`).join("")}）` : ""}`;
  }
  if (clicked.length) {
    const list = clicked.map((t) => `「${t}」`).join("");
    if (p.waiting) return `只点了${list}，停在发布前一步`;
    // 什么值得买：先点入口打开编辑器，草稿由平台自动保存
    if (p.autoSaved) return `只点了${list}，草稿由平台自动保存`;
    return `只点了${list}`;
  }
  if (p.waiting) {
    return p.id === "cnblogs"
      ? "未点击任何保存或发布按钮，停在编辑页"
      : "未点击任何保存或发布按钮，停在发布前一步";
  }
  if (p.autoSaved) return "未点击任何按钮（平台自动存草稿）";
  return "未点击任何按钮";
}
