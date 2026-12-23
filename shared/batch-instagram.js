/** 在本轮已有的后台列表页翻页。由 chrome.scripting 注入，不能引用模块变量。 */
export function advanceInstagramFeed() {
  if (!document.hidden || location.origin !== "https://www.instagram.com" || location.pathname !== "/") return;
  // 短视频和轮播高度不同，直接滚到最后一张已读取的卡片。后台页可能暂停动画。
  const items = document.querySelectorAll('main article, [role="main"] [role="article"]');
  const last = items[items.length - 1];
  if (last && last.getBoundingClientRect().bottom > window.innerHeight) last.scrollIntoView({ block: "end", behavior: "instant" });
  else window.scrollBy({ top: window.innerHeight, behavior: "instant" });
}
