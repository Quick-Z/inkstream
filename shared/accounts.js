/**
 * 墨川 inkstream — 平台账号清单
 *
 * 设置页的「账号检测」用这份清单：每个平台给出
 *   - openUrl：点名字 / 图标时打开哪里（没登录时就是登录入口）
 *   - probeUrl：用哪个地址去问浏览器「有没有该平台的 Cookie」
 *   - cookies：命中任意一个就当作已登录；有的平台会从 Cookie 的值里取账号名
 *
 * probeUrl 必须落在 manifest 的 host_permissions 里，否则 chrome.cookies 拿不到。
 * 这里只放登录态相关的 Cookie，像 a1 / device_id / guest_id 这类设备标识不算。
 */

export const ACCOUNT_PLATFORMS = [
  {
    id: "wechat",
    label: "微信公众号",
    short: "公众号",
    uses: ["发布", "采集"],
    tone: { bg: "rgba(7, 193, 96, 0.13)", ink: "#0f7a45", text: "微" },
    openUrl: "https://mp.weixin.qq.com/",
    probeUrl: "https://mp.weixin.qq.com/",
    cookies: ["slave_sid", "bizuin", "slave_user", "data_ticket"]
  },
  {
    id: "juejin",
    label: "稀土掘金",
    short: "掘金",
    uses: ["发布"],
    tone: { bg: "rgba(30, 128, 255, 0.14)", ink: "#1a5fb4", text: "掘" },
    openUrl: "https://juejin.cn/",
    probeUrl: "https://juejin.cn/",
    cookies: ["sessionid", "sessionid_ss", "sid_tt"]
  },
  {
    id: "segmentfault",
    label: "思否",
    short: "思否",
    uses: ["发布"],
    tone: { bg: "rgba(0, 154, 116, 0.14)", ink: "#0b6b52", text: "思" },
    openUrl: "https://segmentfault.com/",
    probeUrl: "https://segmentfault.com/",
    cookies: ["sl-session"]
  },
  {
    id: "csdn",
    label: "CSDN",
    short: "CSDN",
    uses: ["发布"],
    tone: { bg: "rgba(226, 74, 58, 0.14)", ink: "#a8331f", text: "CS" },
    openUrl: "https://www.csdn.net/",
    probeUrl: "https://blog.csdn.net/",
    cookies: ["UserToken", "UserName", "UserNick"]
  },
  {
    id: "cnblogs",
    label: "博客园",
    short: "博客园",
    uses: ["发布"],
    tone: { bg: "rgba(76, 110, 245, 0.14)", ink: "#3b4f9e", text: "博" },
    openUrl: "https://i.cnblogs.com/",
    probeUrl: "https://i.cnblogs.com/",
    cookies: [".CNBlogsCookie", ".Cnblogs.AspNetCore.Cookies", ".Cnblogs.Account.Session"]
  },
  {
    id: "cto51",
    label: "51CTO",
    short: "51CTO",
    uses: ["发布"],
    tone: { bg: "rgba(255, 102, 0, 0.14)", ink: "#a34400", text: "51" },
    openUrl: "https://blog.51cto.com/",
    probeUrl: "https://blog.51cto.com/",
    cookies: ["pub_sauth1", "pub_sauth2", "pub_cookietime"]
  },
  {
    id: "zhihu",
    label: "知乎",
    short: "知乎",
    uses: ["发布"],
    tone: { bg: "rgba(0, 102, 255, 0.14)", ink: "#0b4fa8", text: "知" },
    openUrl: "https://www.zhihu.com/",
    probeUrl: "https://zhuanlan.zhihu.com/",
    cookies: ["z_c0"]
  },
  {
    id: "toutiao",
    label: "头条号",
    short: "头条号",
    uses: ["发布"],
    tone: { bg: "rgba(240, 58, 58, 0.14)", ink: "#a52a2a", text: "头" },
    openUrl: "https://mp.toutiao.com/",
    probeUrl: "https://mp.toutiao.com/",
    cookies: ["sessionid", "sid_tt", "passport_auth_status"]
  },
  {
    id: "smzdm",
    label: "什么值得买",
    short: "值得买",
    uses: ["发布"],
    tone: { bg: "rgba(255, 64, 64, 0.14)", ink: "#a52a2a", text: "什" },
    openUrl: "https://post.smzdm.com/tougao/",
    probeUrl: "https://post.smzdm.com/",
    cookies: ["sess", "user", "smzdm_id"]
  },
  {
    id: "xhs",
    label: "小红书",
    short: "小红书",
    uses: ["发布", "采集"],
    tone: { bg: "rgba(255, 36, 66, 0.11)", ink: "#b3172f", text: "小" },
    openUrl: "https://creator.xiaohongshu.com/publish/publish",
    probeUrl: "https://creator.xiaohongshu.com/publish/publish",
    cookies: ["web_session", "id_token", "customerClientId", "galaxy_creator_session_id"]
  },
  {
    id: "instagram",
    label: "Instagram",
    short: "Instagram",
    uses: ["发布", "采集"],
    tone: { bg: "rgba(225, 48, 108, 0.12)", ink: "#a82a58", text: "IG" },
    openUrl: "https://www.instagram.com/",
    probeUrl: "https://www.instagram.com/",
    cookies: ["sessionid", "ds_user_id"]
  },
  {
    id: "x",
    label: "X（Twitter）",
    short: "X",
    uses: ["发布", "采集"],
    tone: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "X" },
    openUrl: "https://x.com/",
    probeUrl: "https://x.com/",
    cookies: ["auth_token", "twid"]
  },
  {
    id: "facebook",
    label: "Facebook",
    short: "Facebook",
    uses: ["发布", "采集"],
    tone: { bg: "rgba(24, 119, 242, 0.12)", ink: "#0f5bbd", text: "f" },
    openUrl: "https://www.facebook.com/",
    probeUrl: "https://www.facebook.com/",
    cookies: ["c_user", "xs"]
  }
];

export function accountById(id) {
  return ACCOUNT_PLATFORMS.find((p) => p.id === id) || null;
}
