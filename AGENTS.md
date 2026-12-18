# 给 Agent 的项目规则（墨川 inkstream）

所有在这个仓库里工作的 Agent 都必须遵守本文件。

## 打包与发版

**打包、发版之前，必须先完整读一遍 [`docs/打包规范.md`](docs/打包规范.md)，并按它执行。** 最要紧的几条：

- 只用 `npm run pack:dev`（开发者版，发 GitHub / 网盘）和 `npm run pack:store`（商店版，只传 Chrome 应用商店）打包。不手动压 zip，不改 `store/build/` 里的产物。
- 两个包不能混发。开发者版里有批量采集、Agent 连接、YouTube 视频下载和「下载到本地」，**绝不**上传到 Chrome 应用商店。商店版支持用户主动单篇采集、本地素材库、写作和推草稿，具体边界见打包规范第 5 节。
- 打包前 `npm run check` 必须全部通过。商店版打包报错时改源码，不绕过 `store/edition.mjs` 的检查。
- 发 GitHub Release、推 tag、传网盘、在商店后台提交，每次都要先得到用户明确同意。
- `store/keys/*.pem` 是私钥：不提交、不进包、不外传。
- 源码里的 `@dev-only … @end-dev-only` 标记不要删，也不要破坏配对。新增「商店版不能有」的功能时，按规范第 4 节四处一起改。
