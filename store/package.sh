#!/usr/bin/env bash
# 墨川 inkstream — 打一个可以直接上传到商店 / GitHub Releases 的 zip
#
# 用法：
#   bash store/package.sh            开发者版（GitHub Releases / 网盘）：功能完整，含 YouTube 视频下载；
#                                    注入固定扩展 ID 的公钥，更新不丢数据
#   bash store/package.sh store      商店版（Chrome 应用商店）：去掉 YouTube 视频下载，不带公钥（商店自己分配 ID）
#   FIXED_ID=0 bash store/package.sh 不带公钥的开发者版（扩展 ID 跟解压路径走）
#   也可以用 npm run pack:dev / npm run pack:store
#
# 两个版本的区别由 store/edition.mjs 处理：源码里 @dev-only 标记圈出来的代码，商店版打包时删掉。
# 打包、发版规则见 docs/打包规范.md（人和 Agent 都必须遵守）。
#
# 产物：
#   store/build/inkstream-<version>.zip            开发者版
#   store/build/inkstream-<version>-store.zip      商店版
#   store/build/inkstream-<version>-release-notes.md
#
# 只取运行期需要的目录，docs/、README、.git、.workbuddy、assets/_icon-backup/（旧图标备份）一律不进包；
# 开发者版解压后只有一个顶层目录 inkstream/，覆盖更新时路径不变；商店版 manifest.json 直接在 zip 最外层（商店要求）。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

EDITION="${1:-dev}"
case "$EDITION" in
  dev | store) ;;
  *)
    echo "版本只能是 dev（开发者版）或 store（商店版），收到：$EDITION" >&2
    exit 1
    ;;
esac

VERSION="$(node -p "require('./manifest.json').version")"
NAME="inkstream-${VERSION}"
[ "$EDITION" = "store" ] && NAME="inkstream-${VERSION}-store"
STAGE_ROOT="store/build/${NAME}"
STAGE="${STAGE_ROOT}/inkstream"
OUT="store/build/${NAME}.zip"
NOTES="store/build/${NAME}-release-notes.md"

INCLUDE=(manifest.json background.js app content shared rules assets CHANGELOG.md)

rm -rf "$STAGE_ROOT" "$OUT" "$NOTES"
mkdir -p "$STAGE"

for item in "${INCLUDE[@]}"; do
  [ -e "$item" ] || {
    echo "缺少 $item" >&2
    exit 1
  }
  rsync -a --exclude "_icon-backup/" "$item" "$STAGE"/
done

find "$STAGE" -name ".DS_Store" -delete

# 按版本裁剪：商店版删掉 @dev-only 代码和对应权限，并检查删干净了
node store/edition.mjs "$EDITION" "$STAGE"

# 固定扩展 ID：默认注入 store/manifest-key.txt 里的公钥。
# 不固定时，Chrome 按解压路径生成扩展 ID，换个文件夹更新就会变成「另一个扩展」，
# IndexedDB / localStorage（文稿、素材、AI 配置）全都读不到；固定后更新到哪都不会换 ID。
# 商店版不带：商店首次上传不收 key 字段，扩展 ID 由商店分配
if [ "$EDITION" = "dev" ] && [ "${FIXED_ID:-1}" != "0" ]; then
  if [ ! -f "store/manifest-key.txt" ]; then
    echo "缺少 store/manifest-key.txt，无法固定扩展 ID" >&2
    exit 1
  fi
  KEY="$(grep -v '^[[:space:]]*#' store/manifest-key.txt | tr -d '\n\r ')"
  if [ -z "$KEY" ]; then
    echo "store/manifest-key.txt 里没有公钥" >&2
    exit 1
  fi
  KEY="$KEY" node - <<'NODE'
const fs = require("fs");
const version = require("./manifest.json").version;
const target = `store/build/inkstream-${version}/inkstream/manifest.json`;
const manifest = JSON.parse(fs.readFileSync(target, "utf8"));
manifest.key = process.env.KEY;
fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + "\n");
NODE
  echo "已注入固定扩展 ID 的公钥"
fi

# Release notes：截取 CHANGELOG 里当前版本的那一段（到下一个版本标题为止）
# 读包里那份（已按版本裁剪过），商店版的说明里才不会混进批量采集这类开发者版功能
node - "$VERSION" "$NOTES" "$STAGE/CHANGELOG.md" <<'NODE'
const fs = require("fs");
const [version, out, src] = process.argv.slice(2);
let text = "";
try {
  text = fs.readFileSync(src, "utf8");
} catch (e) {
  process.exit(0);
}
const lines = text.split(/\r?\n/);
const head = new RegExp(`^##\\s+v?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`);
let started = false;
const body = [];
for (const line of lines) {
  if (head.test(line)) {
    started = true;
    continue;
  }
  if (started && /^##\s+/.test(line)) break;
  if (started) body.push(line);
}
const notes = body.join("\n").trim();
if (notes) fs.writeFileSync(out, notes + "\n");
NODE

# 可复现：把包内所有文件的时间戳统一成同一个值（默认取当前 commit 的时间），
# 否则同一份源码打两次会得到两个不同 SHA-256，网盘那份就没法用正文里的校验值核对。
STAMP="${SOURCE_DATE_EPOCH:-$(git log -1 --format=%cd --date=format:%Y%m%d%H%M.%S 2>/dev/null || echo 202601010000.00)}"
find "$STAGE" -exec touch -t "$STAMP" {} +

if [ "$EDITION" = "store" ]; then
  # 商店要求 manifest.json 在 zip 最外层，不能套文件夹
  ( cd "$STAGE" && zip -qrX "$ROOT/$OUT" . -x "*.DS_Store" )
else
  # 开发者版解压后是一个 inkstream/ 文件夹，方便「加载已解压的扩展程序」和覆盖更新
  ( cd "$STAGE_ROOT" && zip -qrX "../${NAME}.zip" inkstream -x "*.DS_Store" )
fi

SHA="$(shasum -a 256 "$OUT" | cut -d' ' -f1)"
BYTES="$(wc -c < "$OUT" | tr -d ' ')"
MB="$(awk -v b="$BYTES" 'BEGIN{printf "%.1f", b/1048576}')"

# Release 正文：只留「在哪下、多大、校验值、怎么装」，更新细节看 CHANGELOG，不在发布页铺开
# 商店版不发 GitHub，不用写
BODY="store/build/${NAME}-release-body.md"
rm -f "$BODY"
[ "$EDITION" = "dev" ] && cat > "$BODY" <<EOF
**[下载 ${NAME}.zip](https://github.com/Quick-Z/inkstream/releases/download/v${VERSION}/${NAME}.zip)**（${MB} MB）

百度网盘备用：[pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA](https://pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA?pwd=lhsj)（提取码 \`lhsj\`）　·　SHA-256：\`${SHA}\`

**怎么装**：解压 → 打开 \`chrome://extensions\` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选中解压出来的 \`inkstream\` 文件夹。需要 Chrome 116 以上。

**切换到商店版前请先备份**。开发者版和商店版是两个独立的扩展，数据不互通。请先在开发者版「设置 → 备份与恢复」导出，再到商店版导入。

更新说明见 [CHANGELOG.md](https://github.com/Quick-Z/inkstream/blob/main/CHANGELOG.md)。
EOF

echo "版本   ${VERSION}（$([ "$EDITION" = "store" ] && echo 商店版 || echo 开发者版)）"
echo "产物   ${OUT}"
[ -f "$NOTES" ] && echo "说明   ${NOTES}"
[ -f "$BODY" ] && echo "正文   ${BODY}"
echo "体积   ${MB} MB"
echo "条目   $(unzip -l "$OUT" | tail -1 | awk '{print $2}')"
echo "校验   ${SHA}"
