/**
 * 墨川 — 平台账号清单
 *
 * 设置页的「账号检测」用这份清单：每个平台给出
 *   - openUrl：点名字 / 图标时打开哪里（没登录时就是登录入口）
 *   - probeUrl：用哪个地址去问浏览器「有没有该平台的 Cookie」
 *   - cookies：命中任意一个就当作已登录；有的平台会从 Cookie 的值里取账号名
 *
 * probeUrl 必须落在 manifest 的 host_permissions 里，否则 chrome.cookies 拿不到。
 * 这里只放登录态相关的 Cookie，像 a1 / device_id / guest_id 这类设备标识不算。
 *
 * guestCookies：游客也会拿到的同名 Cookie（小红书的 web_session、思否的 sl-session）。
 * 只有「登录后才会有的」才算已登录；只剩游客 Cookie 时探测返回 unknown ——
 * 既不能说已登录（会漏掉推送前的提醒），也不能断言没登录（会误拦真登录的人）。
 * 这类站真正的判断交给页面适配器：未登录会被踢到登录页，适配器一眼就认得（见 content/adapter.js 的 loginWallKind）。
 *
 * uses 是卡片上的用途标签（UI-49）：墨川从不替你点「发布」，所以不写「发布」——
 *   推草稿：推到平台的草稿箱；推送：填好发帖框后停在发布前（Instagram、X、Facebook 没有稳定的草稿箱）；采集：能从这里收素材。
 */

/** 用途标签的悬停说明（设置页「平台账号」用） */
export const ACCOUNT_USE_HINTS = Object.freeze({
  推草稿: "能把文稿推到这个平台的草稿箱，最后的「发布」由你自己点",
  推送: "能把内容填进这个平台的发帖框：平台给存草稿时存进草稿，否则停在发布前一步，发不发由你决定",
  采集: "能从这个平台采集正文、图片和视频"
});

/** 算「能推送」的用途标签 */
export const PUSH_USES = Object.freeze(["推草稿", "推送"]);

export const ACCOUNT_PLATFORMS = [
  {
    id: "wechat",
    label: "微信公众号",
    short: "公众号",
    uses: ["推草稿", "采集"],
    tone: { bg: "rgba(7, 193, 96, 0.13)", ink: "#0f7a45", text: "微" },
    openUrl: "https://mp.weixin.qq.com/",
    probeUrl: "https://mp.weixin.qq.com/",
    cookies: ["slave_sid", "bizuin", "slave_user", "data_ticket"]
  },
  {
    id: "juejin",
    label: "稀土掘金",
    short: "掘金",
    uses: ["推草稿"],
    tone: { bg: "rgba(30, 128, 255, 0.14)", ink: "#1a5fb4", text: "掘" },
    openUrl: "https://juejin.cn/",
    probeUrl: "https://juejin.cn/",
    cookies: ["sessionid", "sessionid_ss", "sid_tt"]
  },
  {
    id: "segmentfault",
    label: "思否",
    short: "思否",
    uses: ["推草稿"],
    tone: { bg: "rgba(0, 154, 116, 0.14)", ink: "#0b6b52", text: "思" },
    openUrl: "https://segmentfault.com/",
    probeUrl: "https://segmentfault.com/",
    cookies: ["sl-session"],
    // 游客也会拿到 sl-session（实测：清空全部 Cookie 后访问首页又会发一个），靠名字分不出登录与否，
    // 只能报 unknown；真正的判断交给适配器（未登录时 /write 会跳到 /user/login）
    guestCookies: ["sl-session"]
  },
  {
    id: "csdn",
    label: "CSDN",
    short: "CSDN",
    uses: ["推草稿"],
    tone: { bg: "rgba(226, 74, 58, 0.14)", ink: "#a8331f", text: "CS" },
    openUrl: "https://www.csdn.net/",
    probeUrl: "https://blog.csdn.net/",
    cookies: ["UserToken"]
  },
  {
    id: "cnblogs",
    label: "博客园",
    short: "博客园",
    uses: ["推送"],
    tone: { bg: "rgba(76, 110, 245, 0.14)", ink: "#3b4f9e", text: "博" },
    openUrl: "https://i.cnblogs.com/",
    probeUrl: "https://i.cnblogs.com/",
    cookies: [".CNBlogsCookie", ".Cnblogs.AspNetCore.Cookies", ".Cnblogs.Account.Session"]
  },
  {
    id: "cto51",
    label: "51CTO",
    short: "51CTO",
    uses: ["推草稿"],
    tone: { bg: "rgba(255, 102, 0, 0.14)", ink: "#a34400", text: "51" },
    openUrl: "https://blog.51cto.com/",
    probeUrl: "https://blog.51cto.com/",
    cookies: ["pub_sauth1", "pub_sauth2"]
  },
  {
    id: "zhihu",
    label: "知乎",
    short: "知乎",
    uses: ["推草稿"],
    tone: { bg: "rgba(0, 102, 255, 0.14)", ink: "#0b4fa8", text: "知" },
    openUrl: "https://www.zhihu.com/",
    probeUrl: "https://zhuanlan.zhihu.com/",
    cookies: ["z_c0"]
  },
  {
    id: "toutiao",
    label: "头条号",
    short: "头条号",
    uses: ["推草稿"],
    tone: { bg: "rgba(240, 58, 58, 0.14)", ink: "#a52a2a", text: "头" },
    openUrl: "https://mp.toutiao.com/",
    probeUrl: "https://mp.toutiao.com/",
    cookies: ["sessionid", "sid_tt", "passport_auth_status"]
  },
  {
    id: "smzdm",
    label: "什么值得买",
    short: "值得买",
    uses: ["推草稿"],
    tone: { bg: "rgba(255, 64, 64, 0.14)", ink: "#a52a2a", text: "什" },
    openUrl: "https://post.smzdm.com/tougao/",
    probeUrl: "https://post.smzdm.com/",
    cookies: ["sess", "user"]
  },
  {
    id: "xhs",
    label: "小红书",
    short: "小红书",
    uses: ["推草稿", "采集"],
    tone: { bg: "rgba(255, 36, 66, 0.11)", ink: "#b3172f", text: "小" },
    openUrl: "https://creator.xiaohongshu.com/publish/publish",
    probeUrl: "https://creator.xiaohongshu.com/publish/publish",
    cookies: ["web_session", "id_token", "galaxy_creator_session_id"],
    // web_session 游客也会发（打开 www.xiaohongshu.com 就有），只有创作者后台的登录凭证才算数
    guestCookies: ["web_session"]
  },
  {
    id: "bilibili",
    label: "哔哩哔哩",
    short: "B 站",
    uses: ["推草稿", "采集"],
    tone: { bg: "rgba(251, 114, 153, 0.12)", ink: "#c2185b", text: "B" },
    openUrl: "https://member.bilibili.com/platform/upload-manager/article?group=draft",
    probeUrl: "https://member.bilibili.com/",
    cookies: ["SESSDATA"]
  },
  {
    id: "instagram",
    label: "Instagram",
    short: "Instagram",
    uses: ["推送", "采集"],
    tone: { bg: "rgba(225, 48, 108, 0.12)", ink: "#a82a58", text: "IG" },
    openUrl: "https://www.instagram.com/",
    probeUrl: "https://www.instagram.com/",
    cookies: ["sessionid", "ds_user_id"]
  },
  {
    id: "x",
    label: "X（Twitter）",
    short: "X",
    uses: ["推送", "采集"],
    tone: { bg: "rgba(15, 20, 25, 0.08)", ink: "#0f1419", text: "X" },
    openUrl: "https://x.com/",
    probeUrl: "https://x.com/",
    cookies: ["auth_token", "twid"]
  },
  {
    id: "facebook",
    label: "Facebook",
    short: "Facebook",
    uses: ["推送", "采集"],
    tone: { bg: "rgba(24, 119, 242, 0.12)", ink: "#0f5bbd", text: "f" },
    openUrl: "https://www.facebook.com/",
    probeUrl: "https://www.facebook.com/",
    cookies: ["c_user", "xs"]
  },
  {
    id: "reddit",
    label: "Reddit",
    short: "Reddit",
    uses: ["推草稿", "采集"],
    tone: { bg: "rgba(255, 69, 0, 0.12)", ink: "#b23a00", text: "R" },
    openUrl: "https://www.reddit.com/",
    probeUrl: "https://www.reddit.com/",
    cookies: ["reddit_session", "token_v2"]
  },
  {
    id: "watcha",
    label: "观猹",
    short: "观猹",
    uses: ["推送"],
    tone: { bg: "rgba(139, 220, 126, 0.2)", ink: "#2f6b28", text: "观" },
    openUrl: "https://watcha.cn/square/discuss",
    probeUrl: "https://watcha.cn/",
    // 观猹的登录态在 localStorage（watcha.accessToken），不是 Cookie；登录检测走页面探测（见 shared/account-probe.js）
    cookies: []
  }
];

export function accountById(id) {
  return ACCOUNT_PLATFORMS.find((p) => p.id === id) || null;
}
