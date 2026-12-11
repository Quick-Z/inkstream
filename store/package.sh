#!/usr/bin/env bash
# 墨川 inkstream — 打一个可以直接上传到商店 / GitHub Releases 的 zip
#
# 用法：
#   bash store/package.sh            普通包（注入固定扩展 ID 的公钥，更新不丢数据）
#   FIXED_ID=0 bash store/package.sh 不带公钥的开发包（扩展 ID 跟解压路径走）
#
# 产物：
#   store/build/inkstream-<version>.zip
#   store/build/inkstream-<version>-release-notes.md
#
# 只取运行期需要的目录，docs/、README、.git、.workbuddy、assets/_icon-backup/（旧图标备份）一律不进包；
# 解压后只有一个顶层目录 inkstream/，覆盖更新时路径不变。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./manifest.json').version")"
NAME="inkstream-${VERSION}"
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

# 固定扩展 ID：默认注入 store/manifest-key.txt 里的公钥。
# 不固定时，Chrome 按解压路径生成扩展 ID，换个文件夹更新就会变成「另一个扩展」，
# IndexedDB / localStorage（文稿、素材、AI 配置）全都读不到；固定后更新到哪都不会换 ID。
if [ "${FIXED_ID:-1}" != "0" ]; then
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
node - "$VERSION" "$NOTES" <<'NODE'
const fs = require("fs");
const [version, out] = process.argv.slice(2);
let text = "";
try {
  text = fs.readFileSync("CHANGELOG.md", "utf8");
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

( cd "$STAGE_ROOT" && zip -qrX "../${NAME}.zip" inkstream -x "*.DS_Store" )

SHA="$(shasum -a 256 "$OUT" | cut -d' ' -f1)"
BYTES="$(wc -c < "$OUT" | tr -d ' ')"
MB="$(awk -v b="$BYTES" 'BEGIN{printf "%.1f", b/1048576}')"

# Release 正文：只留「在哪下、多大、校验值、怎么装」，更新细节看 CHANGELOG，不在发布页铺开
BODY="store/build/${NAME}-release-body.md"
cat > "$BODY" <<EOF
**[下载 ${NAME}.zip](https://github.com/Quick-Z/inkstream/releases/download/v${VERSION}/${NAME}.zip)**（${MB} MB）

百度网盘备用：[pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA](https://pan.baidu.com/s/1dyHgn7OX7cDZdwiMpi-hNA?pwd=lhsj)（提取码 \`lhsj\`）　·　SHA-256：\`${SHA}\`

**怎么装**：解压 → 打开 \`chrome://extensions\` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选中解压出来的 \`inkstream\` 文件夹。需要 Chrome 116 以上。

更新说明见 [CHANGELOG.md](https://github.com/Quick-Z/inkstream/blob/main/CHANGELOG.md)。
EOF

echo "版本   ${VERSION}"
echo "产物   ${OUT}"
[ -f "$NOTES" ] && echo "说明   ${NOTES}"
echo "正文   ${BODY}"
echo "体积   ${MB} MB"
echo "条目   $(unzip -l "$OUT" | tail -1 | awk '{print $2}')"
echo "校验   ${SHA}"
