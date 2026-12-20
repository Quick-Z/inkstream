#!/usr/bin/env python3
"""墨川 inkstream 图标生成器。

蓝色母版是 docs/inkstream-icon-1024.png。商店版原色导出到 store/assets/，
开发者版在缩小前调成金色，导出到 assets/。两套尺寸与 manifest.json 一致。

    python3 tools/make-icon.py                       # 从母版导出
    python3 tools/make-icon.py ~/Downloads/new.png   # 换一张图重做母版

换图后需重新核对裁切参数（SRC_BOX / RADIUS）和金色调色范围。
"""
import pathlib
import sys

from PIL import Image, ImageChops, ImageDraw, ImageOps

ROOT = pathlib.Path(__file__).resolve().parent.parent
MASTER = ROOT / "docs/inkstream-icon-1024.png"
SIZES = (16, 32, 48, 128)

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


def gold_icon(master):
    red, _, blue, alpha = master.split()
    # 玻璃底的明暗在红通道里最清楚。保留墨色和边缘高光，给中间色调染上浅金色。
    glass = ImageOps.colorize(
        red, black="#201f1d", mid="#ffca56", white="#fffef9",
        blackpoint=32, midpoint=198, whitepoint=247,
    )
    # 蓝色块的蓝红差约 200，玻璃底低于 55。用软蒙版保留交界处的细白缝。
    mask = ImageChops.subtract(blue, red).point(lambda v: (v - 55) * 2)
    gold = ImageOps.colorize(
        Image.linear_gradient("L").resize(master.size),
        black="#ffbe15", mid="#e8a10c", white="#c17b00",
        blackpoint=107, midpoint=150, whitepoint=202,
    )
    icon = Image.composite(gold, glass, mask)
    icon.putalpha(alpha)
    return icon


def derive():
    master = Image.open(MASTER).convert("RGBA")
    for folder, image in [("store/assets", master), ("assets", gold_icon(master))]:
        for s in SIZES:
            icon = image.resize((s, s), Image.LANCZOS)
            dest = ROOT / folder / f"icon{s}.png"
            # 已优化过的 PNG 在像素相同时保留原文件。
            if not dest.exists() or Image.open(dest).convert("RGBA") != icon:
                icon.save(dest, optimize=True)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        cut(sys.argv[1])
    derive()
    print("done")
