#!/usr/bin/env bash
# 墨川 inkstream — 打一个可以直接上传到商店 / GitHub Releases 的 zip
#
# 用法：bash store/package.sh
# 产物：store/build/inkstream-<version>.zip
#
# 只取运行期需要的目录，docs/、README、.git、.workbuddy 一律不进包。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./manifest.json').version")"
NAME="inkstream-${VERSION}"
STAGE="store/build/${NAME}"
OUT="store/build/${NAME}.zip"

INCLUDE=(manifest.json background.js app content shared rules assets)

rm -rf "$STAGE" "$OUT"
mkdir -p "$STAGE"

for item in "${INCLUDE[@]}"; do
  [ -e "$item" ] || {
    echo "缺少 $item" >&2
    exit 1
  }
  rsync -a "$item" "$STAGE"/
done

find "$STAGE" -name ".DS_Store" -delete

( cd "$STAGE" && zip -qr "../${NAME}.zip" . -x "*.DS_Store" )

echo "版本   ${VERSION}"
echo "产物   ${OUT}"
echo "体积   $(du -h "$OUT" | cut -f1)"
echo "条目   $(unzip -l "$OUT" | tail -1 | awk '{print $2}')"
echo "校验   $(shasum -a 256 "$OUT" | cut -d' ' -f1)"
