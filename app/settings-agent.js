/**
 * 墨川 — 设置页「Agent 连接」
 *
 * 打开「允许 Agent 控制」后，墨川会去连本机的「墨川连接器」（connector/inkstream-connector.mjs），
 * 让 Claude Code、Codex、WorkBuddy 等 Agent 客户端能叫墨川去采集素材。默认关闭。
 *
 * 第一次用：复制「安装口令」发给 Agent，它会按 connector/AGENT_INSTALL.md 自己装好连接器、填好配对口令、接上客户端。
 * 配对口令只存在本机（chrome.storage.local 和连接器的 ~/.inkstream/connector.json），换口令后旧的连接器会连不上。
 *
 * 连线本身在 service worker 里（shared/agent-link.js），这里只改配置、显示状态。
 */

import {
  AGENT_CONFIG_KEY,
  AGENT_STATUS_KEY,
  AGENT_JOB_KEY as JOB_KEY,
  AGENT_INSTALL_URL,
  AGENT_UPDATE_TEXT,
  AGENT_UNINSTALL_TEXT,
  connectorOutdated
} from "../shared/agent-keys.js";
import { confirmDialog, toast } from "./delete-undo.js";

// 去掉容易看错的 0 / O、1 / I / L
const TOKEN_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const $ = (id) => document.getElementById(id);

function newToken() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => TOKEN_CHARS[b % TOKEN_CHARS.length]).join("");
}

/** 显示时每 4 位一段，方便核对；连接器那边会去掉连字符 */
function prettyToken(token) {
  return String(token || "").replace(/(.{4})(?=.)/g, "$1-");
}

function installText(token) {
  return `请按这份说明帮我安装并配置「墨川连接器」：${AGENT_INSTALL_URL}\n配对口令：${prettyToken(token)}`;
}

async function readConfig() {
  const got = await chrome.storage.local.get(AGENT_CONFIG_KEY);
  const cfg = got[AGENT_CONFIG_KEY] || {};
  return { enabled: !!cfg.enabled, token: String(cfg.token || "") };
}

async function writeConfig(cfg) {
  await chrome.storage.local.set({ [AGENT_CONFIG_KEY]: cfg });
}

const STATUS_TEXT = {
  off: ["off", "未开启"],
  waiting: ["wait", "等墨川连接器连上…（Agent 客户端开着时会自动连上；刚打开开关最多等 1 分钟）"],
  connected: ["ok", "已连上墨川连接器"],
  bad_token: ["bad", "连接器的配对口令和这里不一致：把下面的安装口令重新发给 Agent，让它重新配置"]
};

function paintStatus(enabled, status) {
  const box = $("agent-status");
  const text = $("agent-status-text");
  if (!box || !text) return;
  const state = enabled ? (status && status.state) || "waiting" : "off";
  const [tone, label] = STATUS_TEXT[state] || STATUS_TEXT.waiting;
  box.dataset.tone = tone;
  text.textContent =
    state === "connected" && status.connectorVersion ? `${label}（连接器 ${status.connectorVersion}）` : label;
  // 只有连上了才知道连接器的版本
  $("agent-update").hidden = !(state === "connected" && connectorOutdated(status.connectorVersion));
}

function paintJob(job) {
  const row = $("agent-job");
  if (!row) return;
  if (!job) {
    row.hidden = true;
    return;
  }
  row.hidden = false;
  const running = job.status === "running";
  const head = running ? "Agent 正在采集" : "上一次 Agent 任务";
  $("agent-job-text").textContent = `${head}：${job.message || ""}`;
  const stop = $("agent-job-stop");
  stop.hidden = !running;
  stop.dataset.jobId = job.id;
}

async function paint() {
  const cfg = await readConfig();
  const got = await chrome.storage.local.get([AGENT_STATUS_KEY, JOB_KEY]);
  const sw = $("agent-enabled");
  if (sw) {
    sw.checked = cfg.enabled;
    sw.setAttribute("aria-checked", cfg.enabled ? "true" : "false");
  }
  $("agent-badge").textContent = cfg.enabled ? "已开启" : "默认关闭";
  $("agent-setup").hidden = !cfg.enabled;
  $("agent-install-text").textContent = cfg.token ? installText(cfg.token) : "";
  $("agent-token").textContent = cfg.token ? prettyToken(cfg.token) : "—";
  // 生成过口令就说明开过、可能装过连接器：开关关着也给卸载说明
  $("agent-uninstall").hidden = !cfg.token;
  paintStatus(cfg.enabled, got[AGENT_STATUS_KEY]);
  paintJob(got[JOB_KEY] || null);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch (e) {
    toast("复制失败，请手动选中复制", { tone: "error" });
  }
}

async function onToggle(input) {
  const cfg = await readConfig();
  const enabled = input.checked;
  // 第一次打开时生成口令；关掉再开沿用原来的，免得已经装好的连接器失效
  const token = cfg.token || (enabled ? newToken() : "");
  await writeConfig({ enabled, token });
  toast(enabled ? "已允许 Agent 控制墨川采集" : "已关闭 Agent 控制");
  paint();
}

async function onRotate() {
  const ok = await confirmDialog({
    title: "换一个配对口令？",
    text: "换了以后，已经装好的墨川连接器会连不上，需要把新的安装口令再发给 Agent 让它重新配置。",
    confirmLabel: "换口令"
  });
  if (!ok) return;
  const cfg = await readConfig();
  await writeConfig({ enabled: cfg.enabled, token: newToken() });
  toast("已换新口令");
  paint();
}

async function onStop(btn) {
  const jobId = btn.dataset.jobId;
  const res = await chrome.runtime.sendMessage({ type: "inkstream:agent-stop", jobId }).catch(() => null);
  toast(res && res.stopped ? "已停止 Agent 任务" : "任务已经结束了");
  paint();
}

export function mountAgent() {
  const sw = $("agent-enabled");
  if (!sw) return;
  sw.addEventListener("change", () => onToggle(sw));
  $("agent-copy").addEventListener("click", async () => {
    const cfg = await readConfig();
    if (cfg.token) copyText(installText(cfg.token), "已复制，粘贴给你的 Agent 即可");
  });
  $("agent-copy-token").addEventListener("click", async () => {
    const cfg = await readConfig();
    if (cfg.token) copyText(prettyToken(cfg.token), "已复制配对口令");
  });
  $("agent-rotate").addEventListener("click", onRotate);
  $("agent-copy-update").addEventListener("click", () => copyText(AGENT_UPDATE_TEXT, "已复制，粘贴给你的 Agent 即可"));
  $("agent-copy-uninstall").addEventListener("click", () => copyText(AGENT_UNINSTALL_TEXT, "已复制，粘贴给你的 Agent 即可"));
  $("agent-job-stop").addEventListener("click", (e) => onStop(e.currentTarget));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[AGENT_CONFIG_KEY] || changes[AGENT_STATUS_KEY] || changes[JOB_KEY]) paint();
  });
  paint();
}
