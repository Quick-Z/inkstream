/** 墨川 — Agent 连接用到的存储键和端口（后台和设置页共用；单独放一个文件，设置页不用把采集引擎也加载进来） */

export const AGENT_CONFIG_KEY = "inkstream:agent"; // { enabled, token }
export const AGENT_STATUS_KEY = "inkstream:agent-status"; // { state: off|waiting|connected|bad_token, at, connectorVersion? }
export const AGENT_JOB_KEY = "inkstream:agent-job"; // 最近一次 Agent 任务
export const AGENT_ALARM = "inkstream-agent-link";
export const CONNECTOR_PORT = 52830;

/**
 * 插件能正常配合的最低连接器版本。以后新增了要连接器配合的功能（新的 MCP 工具），把这里调到那个版本，
 * 旧连接器连上时设置页会提示「需要更新」，Agent 查状态时也会收到更新说明。
 */
export const MIN_CONNECTOR_VERSION = "0.1.0";

/** 比较 "1.2.3" 形式的版本号：a < b 返回负数，相等 0，a > b 正数；认不出的段当 0 */
export function compareVersions(a, b) {
  const pa = String(a || "").split(".");
  const pb = String(b || "").split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
    if (d) return d;
  }
  return 0;
}

/** 连上的连接器是否旧了：没报版本的（极早期的测试版）也当旧的 */
export function connectorOutdated(version) {
  return compareVersions(version || "0", MIN_CONNECTOR_VERSION) < 0;
}

export const AGENT_INSTALL_URL = "https://raw.githubusercontent.com/Quick-Z/inkstream/main/connector/AGENT_INSTALL.md";
/** 更新 / 卸载都在同一份说明里，不需要配对口令 */
export const AGENT_UPDATE_TEXT = `请按这份说明里「更新连接器」一节，帮我把「墨川连接器」更新到最新版：${AGENT_INSTALL_URL}`;
export const AGENT_UNINSTALL_TEXT = `请按这份说明里「卸载连接器」一节，帮我把「墨川连接器」卸载干净：${AGENT_INSTALL_URL}`;
