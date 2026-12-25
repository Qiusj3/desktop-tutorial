#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
驿盾 YIDUN — 源码静态自检
=========================

本机没有 ESP32 工具链时（或 CI 里还没有装 PlatformIO 时），这个脚本兜住
最容易被忽略、但一定导致编译失败的三类问题：

  1. 括号/引号不配对（手写驱动时最常见的错误）
  2. #include "..." 指向不存在的文件
  3. 头文件里声明了、.cpp 里忘了定义（链接期才会报的 undefined reference）

它【不是】编译器替代品，也不检查语法细节。跑通它只说明"没有低级错误"，
不说明"能编译"。真正的验证永远是 `pio run`。

用法：
    python tools/check_sources.py
    python tools/check_sources.py --root ..      # 指定固件根目录
"""

from __future__ import annotations

import argparse
import os
import re
import sys

SOURCE_EXT = {".h", ".hpp", ".c", ".cpp", ".cc"}


# ---------------------------------------------------------------------------
#  去掉注释和字符串，避免把注释里的括号计入统计
# ---------------------------------------------------------------------------
def strip_code(text: str) -> str:
    out = []
    i, n = 0, len(text)
    state = None  # None | 'line' | 'block' | 'str' | 'chr' | 'raw'

    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""

        if state is None:
            if c == "/" and nxt == "/":
                state = "line"
                i += 2
                continue
            if c == "/" and nxt == "*":
                state = "block"
                i += 2
                continue
            if c == '"':
                state = "str"
                out.append(" ")
                i += 1
                continue
            if c == "'":
                state = "chr"
                out.append(" ")
                i += 1
                continue
            out.append(c)
            i += 1
            continue

        if state == "line":
            if c == "\n":
                state = None
                out.append("\n")
            i += 1
            continue

        if state == "block":
            if c == "*" and nxt == "/":
                state = None
                i += 2
                continue
            if c == "\n":
                out.append("\n")
            i += 1
            continue

        if state == "str":
            if c == "\\":
                i += 2
                continue
            if c == '"':
                state = None
            i += 1
            continue

        if state == "chr":
            if c == "\\":
                i += 2
                continue
            if c == "'":
                state = None
            i += 1
            continue

    return "".join(out)


def check_balance(path: str, text: str) -> list[str]:
    code = strip_code(text)
    pairs = {")": "(", "]": "[", "}": "{"}
    stack = []
    line = 1
    problems = []

    for ch in code:
        if ch == "\n":
            line += 1
            continue
        if ch in "([{":
            stack.append((ch, line))
        elif ch in ")]}":
            if not stack:
                problems.append(f"{path}:{line} 多余的闭合符号 '{ch}'")
                continue
            open_ch, open_line = stack.pop()
            if open_ch != pairs[ch]:
                problems.append(
                    f"{path}:{line} '{ch}' 与第 {open_line} 行的 '{open_ch}' 不匹配"
                )

    for ch, ln in stack:
        problems.append(f"{path}:{ln} '{ch}' 未闭合")
    return problems


# ---------------------------------------------------------------------------
#  include 解析
# ---------------------------------------------------------------------------
INCLUDE_RE = re.compile(r'^\s*#\s*include\s+"([^"]+)"', re.MULTILINE)


def check_includes(path: str, text: str, include_dirs: list[str]) -> list[str]:
    problems = []
    base = os.path.dirname(path)
    for inc in INCLUDE_RE.findall(text):
        candidates = [os.path.join(base, inc)] + [os.path.join(d, inc) for d in include_dirs]
        if not any(os.path.isfile(c) for c in candidates):
            problems.append(f"{path} 引用了不存在的头文件: {inc}")
    return problems


# ---------------------------------------------------------------------------
#  头文件里声明的类成员 / 自由函数，是否在某个 .cpp 里有定义
# ---------------------------------------------------------------------------
CLASS_RE = re.compile(r"\bclass\s+(\w+)\s*(?::[^{]*)?\{", re.MULTILINE)
# 形如 `bool begin(TwoWire& bus, uint8_t addr = 0x44);` 的成员声明
# 注意：不能要求行尾（\s*$），否则单行写的类声明会被漏掉——检查器自身的
# 假阴性比它要查的 bug 更危险。
METHOD_RE = re.compile(
    r"(?:^|[;{}])\s*(?:virtual\s+|static\s+|inline\s+|explicit\s+)*"
    r"([A-Za-z_][\w:<>,\s\*&\[\]]*?)\s+"
    r"(\w+)\s*\(([^;{}]*)\)\s*(?:const\s*)?(?:noexcept\s*)?(?=;)",
    re.MULTILINE,
)

SKIP_NAMES = {"if", "for", "while", "switch", "return", "sizeof", "new", "delete"}


def declared_methods(header_text: str) -> dict[str, set[str]]:
    """返回 {类名: {方法名}}；只收集类体内部的普通成员函数声明"""
    result: dict[str, set[str]] = {}
    for m in CLASS_RE.finditer(header_text):
        cls = m.group(1)
        # 从 { 开始做括号匹配，取出类体
        start = m.end() - 1
        depth = 0
        end = None
        for i in range(start, len(header_text)):
            if header_text[i] == "{":
                depth += 1
            elif header_text[i] == "}":
                depth -= 1
                if depth == 0:
                    end = i
                    break
        if end is None:
            continue
        body = header_text[start + 1 : end]

        names = set()
        for mm in METHOD_RE.finditer(body):
            name = mm.group(2)
            if name in SKIP_NAMES or name == cls:
                continue
            # 内联定义（{} 结尾）已在头文件里实现，不需要 .cpp
            names.add(name)
        result.setdefault(cls, set()).update(names)
    return result


def check_definitions(header_paths, cpp_texts) -> list[str]:
    problems = []
    for hp in header_paths:
        try:
            text = open(hp, encoding="utf-8").read()
        except OSError:
            continue
        decls = declared_methods(text)
        if not decls:
            continue
        for cls, names in decls.items():
            for name in names:
                pattern = re.compile(rf"\b{cls}::{name}\s*\(")
                if not any(pattern.search(t) for t in cpp_texts):
                    problems.append(
                        f"{hp}: {cls}::{name}() 有声明但找不到定义"
                    )
    return problems


# ---------------------------------------------------------------------------
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    print(f"检查目录: {root}")

    include_dir = os.path.join(root, "include")
    src_dir = os.path.join(root, "src")
    include_dirs = [include_dir, src_dir]

    files = []
    for base in (include_dir, src_dir):
        for dirpath, _dirnames, filenames in os.walk(base):
            for fn in filenames:
                if os.path.splitext(fn)[1] in SOURCE_EXT:
                    files.append(os.path.join(dirpath, fn))

    if not files:
        print("没有找到源文件")
        return 1

    problems: list[str] = []
    cpp_texts: list[str] = []
    header_paths: list[str] = []

    for path in sorted(files):
        try:
            text = open(path, encoding="utf-8").read()
        except OSError as e:
            problems.append(f"{path} 读取失败: {e}")
            continue

        rel = os.path.relpath(path, root)
        problems += [p.replace(path, rel) for p in check_balance(path, text)]
        problems += [p.replace(path, rel) for p in check_includes(path, text, include_dirs)]

        if path.endswith((".cpp", ".cc", ".c")):
            cpp_texts.append(text)
        else:
            header_paths.append(path)

    problems += check_definitions(header_paths, cpp_texts)

    print(f"文件数: {len(files)}　（头 {len(header_paths)} / 实现 {len(cpp_texts)}）")

    if problems:
        print(f"\n发现 {len(problems)} 个问题：\n")
        for p in sorted(problems):
            print("  ✗ " + p)
        return 1

    print("\n✓ 括号、引号、头文件引用、声明-定义配对：全部通过")
    print("  注意：这只是静态自检，不等于编译通过。请务必跑一次 `pio run`。")
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
