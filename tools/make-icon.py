#!/usr/bin/env python3
"""墨川 inkstream 图标生成器。

母版是 docs/inkstream-icon-1024.png：把生图里的磨砂玻璃板裁成圆角正方形。
不带参数运行 = 从母版导出 16/48/128；传入一张新图 = 重新裁母版再导出。

    python3 tools/make-icon.py                       # 从母版导出
    python3 tools/make-icon.py ~/Downloads/new.png   # 换一张图重做母版

裁切参数（SRC_BOX / RADIUS）对着当前这张图量出来的，换图要重新量。
"""
import pathlib
import sys

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
MASTER = ROOT / "docs/inkstream-icon-1024.png"
SIZES = (16, 48, 128)

# 原图 1360x768，玻璃板的四边在像素上量出来是这些值
SRC_BOX = (318, 33, 1040, 730)
RADIUS = 158  # 圆角半径，按 1024 见方算


def cut(src_path):
    src = Image.open(src_path).convert("RGBA")
    tile = src.crop(SRC_BOX).resize((1024, 1024), Image.LANCZOS)
    ss = 4
    mask = Image.new("L", (1024 * ss, 1024 * ss), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, 1024 * ss - 1, 1024 * ss - 1], radius=RADIUS * ss, fill=255
    )
    tile.putalpha(mask.resize((1024, 1024), Image.LANCZOS))
    tile.save(MASTER)


def derive():
    master = Image.open(MASTER).convert("RGBA")
    for s in SIZES:
        master.resize((s, s), Image.LANCZOS).save(ROOT / f"assets/icon{s}.png")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        cut(sys.argv[1])
    derive()
    print("done")
