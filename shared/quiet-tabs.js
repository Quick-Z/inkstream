/** 开发者版：先将空白页静音、折叠，再加载内容。列表和详情各用一个固定标签页。 */
const TAB_EDIT_BUSY = /Tabs cannot be edited right now|user may be dragging a tab/i;
const tabSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 用户正在拖动浏览器标签页时，Chrome 会暂时拒绝所有标签编辑操作。
 * 这不是业务失败，等拖动结束再执行即可，别让后台采集 / 同步因此报错。
 */
export async function retryTabEdit(fn, { timeout = 15000, interval = 200 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      const message = String((error && error.message) || error || "");
      if (!TAB_EDIT_BUSY.test(message) || Date.now() >= deadline) throw error;
      await tabSleep(interval);
    }
  }
}

async function blankTab(windowId) {
  const tab = await retryTabEdit(() => chrome.tabs.create({ windowId, url: "about:blank", active: false }));
  try {
    await retryTabEdit(() => chrome.tabs.update(tab.id, { muted: true, autoDiscardable: false }));
    return tab.id;
  } catch (error) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    throw error;
  }
}

function belongsTo(tab, group) {
  return tab.windowId === group.windowId && tab.groupId === group.groupId && !tab.active;
}

// 只在折叠组内工作。旧会话的 expanded 标记也不能授权在展开的组内加载内容。
export async function quietWorkTab(group, tabId = group.tabId) {
  const ids = [...new Set([group.tabId, group.detailId, tabId])];
  const [state, ...tabs] = await Promise.all([
    chrome.tabGroups.get(group.groupId),
    ...ids.map((id) => chrome.tabs.get(id))
  ]).catch((error) => {
    if (/No (?:tab|group) with id|Invalid (?:tab|group) ID/i.test(error.message)) return [];
    throw error;
  });
  if (!state?.collapsed || state.shared || state.windowId !== group.windowId) return null;
  if (!tabs.every((tab) => tab && belongsTo(tab, group) && tab.mutedInfo?.muted)) return null;
  // 两页都要核对归属，但冻结状态只属于正在使用的那一页。
  return tabs[ids.indexOf(tabId)];
}

export async function createQuietGroup(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0 || !chrome.tabGroups) {
    throw new Error("无法在当前窗口折叠标签页，请在普通浏览器窗口中重新加载墨川");
  }
  const tabIds = [];
  try {
    tabIds.push(await blankTab(windowId));
    tabIds.push(await blankTab(windowId));
    const groupId = await retryTabEdit(() => chrome.tabs.group({ tabIds, createProperties: { windowId } }));
    const group = { windowId, groupId, tabId: tabIds[0], detailId: tabIds[1] };
    await retryTabEdit(() => chrome.tabGroups.update(groupId, { title: "墨川", color: "grey", collapsed: true }));
    if (!(await quietWorkTab(group))) throw new Error("标签组未能折叠或静音");
    return group;
  } catch (error) {
    await Promise.all(tabIds.map((id) => chrome.tabs.remove(id).catch(() => {})));
    throw error;
  }
}

// 只有还没导航的空白页可以安全重建。导航一旦发出，即使没收到响应也不能重开编辑器。
export class QuietTabSetupError extends Error {}

// 推草稿另开标签页，部分平台的草稿只保存在页面中，采集结束后要留给用户。
export async function openQuietTab(group, url) {
  let id, navigating = false;
  try {
    if (!await quietWorkTab(group)) throw new Error("后台采集标签组已变更");
    id = await blankTab(group.windowId);
    await retryTabEdit(() => chrome.tabs.group({ groupId: group.groupId, tabIds: [id] }));
    if (!await quietWorkTab(group, id)) throw new Error("未能将新页面放入后台标签组");
    navigating = true;
    const tab = await retryTabEdit(() => chrome.tabs.update(id, { url, autoDiscardable: true }));
    if (!tab) throw new Error("未能打开后台标签页");
    return tab;
  } catch (error) {
    if (id != null) await chrome.tabs.remove(id).catch(() => {});
    if (!navigating) throw new QuietTabSetupError(error.message, { cause: error });
    throw error;
  }
}

export async function closeQuietGroup(group) {
  // 只关本轮持有、仍在原组的两个采集页，用户的窗口和后来加入的标签页都要保留。
  await Promise.all([group.tabId, group.detailId].map(async (id) => {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && belongsTo(tab, group)) await retryTabEdit(() => chrome.tabs.remove(id)).catch(() => {});
  }));
}
