/** 墨川 inkstream — 推送任务的共享逻辑（后台与界面共用） */

export const STAGE_LABEL = {
  open: "打开页面",
  title: "填写标题",
  text: "正文",
  paste: "粘贴正文",
  image: "图片",
  topic: "话题",
  writing: "写入正文",
  save: "保存草稿"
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
    case "save":
      return "保存草稿";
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
    case "save":
      return 0.96;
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
/*   waiting        boolean   停在发布前一步（Instagram 等无草稿箱平台）  */
/*   adapterVersion number    页面适配器版本（MAIN world 才读得到，靠结果带回） */
/*   warning        string    保存时平台弹出的提示（可能为空）            */
/* ------------------------------------------------------------------ */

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
  xhs: "小红书",
  instagram: "Instagram",
  x: "X",
  facebook: "Facebook"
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
    adapterVersion: res && typeof res.adapterVersion === "number" ? res.adapterVersion : null,
    warning: detail.warning ? String(detail.warning).slice(0, 200) : null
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
  if (clicked.length) {
    const list = clicked.map((t) => `「${t}」`).join("");
    if (p.waiting) return `只点了${list}，停在发布前一步`;
    // 什么值得买：先点入口打开编辑器，草稿由平台自动保存
    if (p.autoSaved) return `只点了${list}，草稿由平台自动保存`;
    return `只点了${list}`;
  }
  if (p.waiting) return "未点击任何保存或发布按钮，停在发布前一步";
  if (p.autoSaved) return "未点击任何按钮（平台自动存草稿）";
  return "未点击任何按钮";
}
