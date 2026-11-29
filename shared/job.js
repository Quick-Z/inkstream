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
