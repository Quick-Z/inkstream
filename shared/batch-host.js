/**
 * 开发者版：批量采集运行器访问扩展 API 的唯一入口。
 * 页面 / 测试里直接用 Chrome 扩展 API；放进隐藏的后台页面时由 offscreen 提供代理，
 * 这样关掉批量采集页后采集和同步仍能在浏览器后台继续。
 */
export function batchHost() {
  if (globalThis.__inkstreamBatchHost) return globalThis.__inkstreamBatchHost;
  const api = globalThis.chrome;
  return {
    storage: api.storage,
    runtime: api.runtime,
    tabs: api.tabs
  };
}
