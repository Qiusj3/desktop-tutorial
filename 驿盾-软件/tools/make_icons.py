#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
驿盾 · 图标生成
=================

从 assets/icon-512.png（透明底）往下生成各档尺寸，并打包 favicon.ico。

想重画图标时：改 assets/icon.svg → 重新导出 512 PNG → 跑这个脚本。

依赖：Pillow
"""

from __future__ import annotations

import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "icon-512.png")
OUT = os.path.join(ROOT, "assets")

SIZES = [16, 24, 32, 48, 64, 128, 180, 192, 256, 512]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]


def main() -> int:
    if not os.path.isfile(SRC):
        print(f"找不到 {SRC}")
        print("先导出 512 的透明 PNG 到 assets/icon-512.png")
        return 1

    im = Image.open(SRC)
    if im.mode != "RGBA":
        im = im.convert("RGBA")

    if im.size != (512, 512):
        im = im.resize((512, 512), Image.LANCZOS)

    for s in SIZES:
        dst = os.path.join(OUT, f"icon-{s}.png")
        if s == 512:
            im.save(dst)
        else:
            im.resize((s, s), Image.LANCZOS).save(dst)
        print(f"  icon-{s}.png")

    ico = os.path.join(OUT, "favicon.ico")
    im256 = im.resize((256, 256), Image.LANCZOS)
    im256.save(ico, format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    print(f"  favicon.ico  ({len(ICO_SIZES)} 档)")

    # 根目录再放一份，给自动请求 /favicon.ico 的浏览器
    root_ico = os.path.join(ROOT, "favicon.ico")
    with open(ico, "rb") as f:
        data = f.read()
    with open(root_ico, "wb") as f:
        f.write(data)
    print("  ../favicon.ico")

    print(f"\n输出目录: {OUT}")
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
