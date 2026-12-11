# 墨川连接器（inkstream-connector）

让 Claude Code、Codex、Cursor、Claude Desktop、WorkBuddy 等 Agent 客户端，通过 MCP 调用墨川浏览器插件采集素材。

```
Agent 客户端 ──MCP(stdio)──> inkstream-connector.mjs ──WebSocket 127.0.0.1:52830──> 墨川插件
```

- 单文件、零依赖，需要 Node.js 18 以上。
- 不进扩展包，`store/package.sh` 只打包插件本身。
- 安装给 Agent 看：[AGENT_INSTALL.md](AGENT_INSTALL.md)。用户在墨川「设置 → Agent 连接」复制安装口令发给 Agent 即可。

## 命令

```sh
node inkstream-connector.mjs                    # 作为 MCP 服务器运行（客户端这样启动）
node inkstream-connector.mjs setup --token XXX  # 保存配对口令
node inkstream-connector.mjs doctor             # 等插件连上，打个招呼
node inkstream-connector.mjs --version
```

环境变量（调试用）：
- `INKSTREAM_HOME`：配置目录，默认 `~/.inkstream`。
- `INKSTREAM_PORT`：端口，默认 52830。插件那边写死 52830，改了插件就连不上，只用于本地调试。

## 工作方式

- **总机**：第一个启动的连接器占住 `127.0.0.1:52830`，墨川插件（service worker）作为 WebSocket 客户端连上来。
- **转发**：同一台电脑上开了多个 Agent 客户端时，后启动的连接器发现端口被占，就把请求用 `POST /rpc` 转给总机。总机退出后，下一个请求会顶上来当总机，插件在 1 分钟内自动重连。
- **握手**：
  1. 总机发 `hello{nonce}`。
  2. 插件回 `auth{proof=HMAC(口令,"ext:"+nonce), nonce'}`。
  3. 总机回 `welcome{proof=HMAC(口令,"hub:"+nonce')}`。

  双方都证明自己知道口令，口令本身不在线上传。
- **请求**：`{t:"req", id, method, params}` → `{t:"res", id, ok, result|error}`。method 只有 `status / collect_feed / collect_urls / job / stop_job` 这几个，插件里由 `shared/agent-tasks.js` 执行。
- **安全**：
  - WebSocket 只接受 `Origin: chrome-extension://…`。
  - `/rpc` 拒绝一切带 `Origin` 头的请求（防网页跨站），并且要用口令签名（`HMAC(口令, "peer:"+ts+":"+sha256(body))`，60 秒内有效）。

## 版本配合

- 插件里的 `MIN_CONNECTOR_VERSION`（`shared/agent-keys.js`）是它能配合的最低连接器版本。连上的连接器比它旧时，设置页显示「连接器需要更新」并给出可复制的更新说明，`inkstream_status` 也会带上 `connector_update` 提醒 Agent。
- 新增要连接器配合的功能（新的 MCP 工具）时：连接器的 `VERSION` 加一档，插件的 `MIN_CONNECTOR_VERSION` 调到同一个版本。
- 反过来，连接器比插件新、调了插件还不认识的方法时，插件会回「墨川插件版本太旧」，提示用户更新插件。
- 更新、卸载的做法写在 [AGENT_INSTALL.md](AGENT_INSTALL.md) 末尾，设置页可以直接复制对应的说明发给 Agent。

## 斜杠命令 `/mc`

- 连接器提供一个 MCP 预设指令 `mc`。支持 prompts 的客户端会自动把它列进斜杠菜单，名字由客户端决定，比如 Claude Code 里是 `/mcp__inkstream__mc`。
- `mc.md` 是同样内容的自定义命令文件。安装时放进 `~/.claude/commands/` 就能在 Claude Code 里用 `/mc`；放进 `~/.codex/prompts/` 就能在 Codex 里用。
- 两处的文字要保持一致：改了 `mc.md`，记得同步改 `inkstream-connector.mjs` 里的 `mcPromptText`。

## MCP 工具

见 [AGENT_INSTALL.md 的附录](AGENT_INSTALL.md#附装好以后怎么用给-agent)。
