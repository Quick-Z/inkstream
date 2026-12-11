/** 墨川 — Agent 连接用到的存储键和端口（后台和设置页共用；单独放一个文件，设置页不用把采集引擎也加载进来） */

export const AGENT_CONFIG_KEY = "inkstream:agent"; // { enabled, token }
export const AGENT_STATUS_KEY = "inkstream:agent-status"; // { state: off|waiting|connected|bad_token, at, connectorVersion? }
export const AGENT_JOB_KEY = "inkstream:agent-job"; // 最近一次 Agent 任务
export const AGENT_ALARM = "inkstream-agent-link";
export const CONNECTOR_PORT = 52830;
