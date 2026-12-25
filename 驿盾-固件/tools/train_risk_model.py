#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
驿盾 YIDUN — 风险评分权重拟合工具
=================================

这个脚本做三件事：

  1. 生成一份【物理上说得通】的合成数据（没有实测数据时，让你能把整条
     训练-部署链路先跑通，而不是卡在"等数据"上）；
  2. 用与固件 risk_engine.cpp 完全一致的 5 个特征做逻辑回归拟合；
  3. 输出可以直接贴进 risk_engine.h 的 C 权重，以及一组可以写进 PPT 的
     指标（准确率、检出提前量）。

为什么特征必须和固件一致：
  训练时用一套特征、部署时用另一套，是这类项目最常见的、也最致命的错误。
  下面 featurize() 里的每一行，都能在 risk_engine.cpp 里找到对应的那一行。

用法：
    python train_risk_model.py                 # 用合成数据
    python train_risk_model.py --csv my.csv    # 用实测数据
    python train_risk_model.py --out ../firmware/include/model_weights.h

实测 CSV 需要这些列（缺列会报错并提示）：
    t, rh, tvoc, co2, label
  t     温度 ℃
  rh    相对湿度 %
  tvoc  已做湿度补偿的 tVOC，ppb
  co2   真 CO2，ppm（没有就填 -1，脚本会自动降级为 4 特征模式）
  label 0=正常 / 1=已进入腐败早期（这一列必须来自送检或可见霉变判定）
"""

from __future__ import annotations

import argparse
import math
import os
import sys

import numpy as np

# ---------------------------------------------------------------------------
#  与固件严格一致的特征工程
# ---------------------------------------------------------------------------
BASELINE_TVOC = None  # 每个仓储单元自己的基线，由调用方传入


def vpd_clip(x, lo, hi):
    return min(max(x, lo), hi)


def dew_point(t: float, rh: float) -> float:
    """Magnus 公式，与 envmath.h 的 yidunDewPointC 完全一致"""
    rh = vpd_clip(rh, 1.0, 100.0)
    a, b = 17.62, 243.12
    g = math.log(rh / 100.0) + a * t / (b + t)
    return b * g / (a - g)


def slope_ppb_per_min(tvoc: np.ndarray, minutes: np.ndarray, window_min: int = 60) -> np.ndarray:
    """
    滑动窗口最小二乘斜率，对应固件 computeSlope()。
    注意固件是在环形缓冲上做的，这里是等价的离线实现。
    """
    n = len(tvoc)
    out = np.zeros(n, dtype=np.float64)
    for i in range(n):
        lo = 0
        while lo < i and minutes[i] - minutes[lo] > window_min:
            lo += 1
        xs = minutes[lo : i + 1] - minutes[i]
        ys = tvoc[lo : i + 1]
        if len(xs) < 4:
            continue
        denom = len(xs) * np.sum(xs * xs) - np.sum(xs) ** 2
        if abs(denom) < 1e-6:
            continue
        out[i] = (len(xs) * np.sum(xs * ys) - np.sum(xs) * np.sum(ys)) / denom
    return out


def featurize(t, rh, tvoc, co2, baseline, co2_baseline):
    """
    返回 5 维特征，顺序与 model_hook.h 的约定一致：
      [0] log2(tvoc / baseline)
      [1] slopeNorm（每小时相对变化）
      [2] rhExcess
      [3] dewTerm
      [4] co2Delta / 800
    """
    tvoc_norm = vpd_clip(tvoc / max(baseline, 1.0), 0.05, 50.0)
    lv = math.log2(max(tvoc_norm, 0.5))

    rh_excess = vpd_clip((rh - 70.0) / 30.0, 0.0, 1.0)

    gap = t - dew_point(t, rh)
    dew_term = 0.0 if gap >= 2.0 else vpd_clip((2.0 - gap) / 2.0, 0.0, 1.5)

    if co2 is None or co2 < 0 or co2_baseline is None:
        cd = 0.0
    else:
        cd = vpd_clip(max(0.0, co2 - co2_baseline) / 800.0, 0.0, 3.0)

    return [lv, 0.0, rh_excess, dew_term, cd]


# ---------------------------------------------------------------------------
#  合成数据：按呼吸作用 + 霉菌生长 + 湿度交叉敏感的简化物理模型
# ---------------------------------------------------------------------------
def synth_series(rng, minutes=1440):
    """
    一个仓储单元的一段时间序列（默认 24 小时）。

    时间尺度是刻意放长的：如果只模拟 6 小时，"气体先动、肉眼后见"的
    时间差会被压缩到几分钟，提前量算出来是负数，看起来像模型没用。
    真实的产后减损场景里，这个差是【小时级】的——这正是项目的价值所在。

    建模思路，也是你实测时应该有的物理直觉：
      · 呼吸作用 → CO2 单调上升（最干净的早期信号，几乎没有干扰源）
      · 霉菌代谢 → tVOC 先缓慢积累，再指数加速
      · 代谢产水 → 腐败进程会自己把湿度顶上去，形成正反馈
      · 肉眼可见霉变 → 比气体信号晚数小时（这正是"提前量"的来源）

    另外刻意注入三类真实干扰，逼模型必须看趋势而不是看电平：
      · 开门换气：tVOC 突然冲高再快速回落
      · 清扫/喷药：短时高浓度 VOC 平台
      · 湿度伪影：未补偿时 MOX 被湿度带偏
    """
    n = minutes + 1
    m = np.arange(n, dtype=np.float64)

    baseline = rng.uniform(150, 600)          # 该仓库的 tVOC 本底
    co2_base = rng.uniform(450, 700)
    t_mean = rng.uniform(12, 28)
    rh_mean = rng.uniform(48, 76)

    # 昼夜波动（真实仓房最显著的特征）
    t = t_mean + 5.0 * np.sin(2 * np.pi * m / 1440.0 + rng.uniform(0, 6.28))
    rh = rh_mean + 8.0 * np.sin(2 * np.pi * m / 1440.0 + 2.0) + rng.normal(0, 1.0, n)
    rh = np.clip(rh, 25, 99)

    # 湿度交叉敏感的残余（补偿后仍剩约 15%）
    artifact = baseline * 0.45 * np.clip((rh - 60) / 40.0, 0, 1)
    tvoc = baseline * (1.0 + rng.normal(0, 0.04, n)) + 0.15 * artifact

    co2 = co2_base + rng.normal(0, 15, n)

    # ---- 腐败过程 ----
    onset = np.inf
    visible = np.inf
    if rng.random() < 0.62:
        onset = rng.uniform(180, 720)
        after = np.maximum(0.0, m - onset)
        tvoc = tvoc + baseline * 2.6 * (1 - np.exp(-after / 95.0))
        co2 = co2 + 30.0 * after / 60.0          # 约 30 ppm/h，呼吸作用的合理量级
        rh = np.clip(rh + 6.0 * (1 - np.exp(-after / 120.0)), 0, 100)
        # 肉眼/扦样能确认霉变，比气体信号晚 5～8 小时
        visible = onset + rng.uniform(300, 480)

    # ---- 干扰源：开门换气（脉冲） ----
    for _ in range(int(rng.integers(0, 4))):
        t0 = rng.uniform(0, minutes - 30)
        dur = rng.uniform(5, 18)
        amp = baseline * rng.uniform(0.9, 2.6)
        idx = (m >= t0) & (m < t0 + dur)
        tvoc[idx] += amp * np.exp(-(m[idx] - t0) / 7.0)

    # ---- 干扰源：清扫/喷药（短平台） ----
    for _ in range(int(rng.integers(0, 3))):
        t0 = rng.uniform(0, minutes - 40)
        dur = rng.uniform(8, 25)
        amp = baseline * rng.uniform(0.5, 1.4)
        idx = (m >= t0) & (m < t0 + dur)
        tvoc[idx] += amp

    tvoc = np.clip(tvoc, 20, 60000)

    return {
        "t": t, "rh": rh, "tvoc": tvoc, "co2": co2,
        "baseline": baseline, "co2_base": co2_base,
        "onset": onset, "visible": visible,
    }


def build_dataset(n_runs=60, seed=42, with_co2=True):
    rng = np.random.default_rng(seed)
    X, y = [], []
    meta = []

    for _ in range(n_runs):
        s = synth_series(rng)
        minutes = np.arange(len(s["tvoc"]), dtype=np.float64)
        slope = slope_ppb_per_min(s["tvoc"], minutes)

        # 标签 = 「霉变过程已经开始（此刻还看不见）」这个隐藏状态。
        # 注意这里的分工：
        #   label   ← onset（不可见的内在状态，模型要预测的东西）
        #   提前量  ← visible - 首次检出（visible 是更晚的可观测事件）
        # 如果反过来用 visible 当标签，模型会学到"等看得见了再报"，
        # 提前量必然是 0 附近——这是这类项目最容易做歪的地方。
        label = (minutes >= s["onset"]).astype(np.float64)

        for i in range(len(s["tvoc"])):
            co2 = s["co2"][i] if with_co2 else -1.0
            f = featurize(s["t"][i], s["rh"][i], s["tvoc"][i], co2,
                          s["baseline"], s["co2_base"] if with_co2 else None)
            f[1] = vpd_clip(slope[i] / max(s["baseline"], 1.0) * 60.0, -8.0, 8.0)
            X.append(f)
            y.append(float(label[i]))
        meta.append(s)

    return np.asarray(X, dtype=np.float64), np.asarray(y, dtype=np.float64), meta


def load_csv(path):
    import csv

    rows = list(csv.DictReader(open(path, newline="", encoding="utf-8-sig")))
    if not rows:
        raise SystemExit("CSV 是空的")

    need = {"t", "rh", "tvoc", "label"}
    have = set(rows[0].keys())
    missing = need - have
    if missing:
        raise SystemExit(f"CSV 缺列: {sorted(missing)}；现有列: {sorted(have)}")

    t = np.array([float(r["t"]) for r in rows])
    rh = np.array([float(r["rh"]) for r in rows])
    tvoc = np.array([float(r["tvoc"]) for r in rows])
    label = np.array([int(float(r["label"])) for r in rows])
    co2 = np.array([float(r.get("co2", -1) or -1) for r in rows])

    # 基线：用前 2% 或前 20 个点的 25 分位，和固件标定策略对齐
    k = max(8, min(120, len(t) // 50 or 8))
    baseline = float(np.percentile(tvoc[:k], 25))
    co2_baseline = float(np.median(co2[:k])) if np.all(co2 > 0) else None

    slope = slope_ppb_per_min(tvoc, np.arange(len(tvoc), dtype=np.float64))

    X = []
    for i in range(len(t)):
        f = featurize(t[i], rh[i], tvoc[i], co2[i] if co2[i] > 0 else -1.0,
                      baseline, co2_baseline)
        f[1] = vpd_clip(float(slope[i]) / max(baseline, 1.0) * 60.0, -8.0, 8.0)
        X.append(f)

    return np.asarray(X), label.astype(np.float64), {
        "baseline": baseline, "co2_baseline": co2_baseline,
    }


# ---------------------------------------------------------------------------
#  逻辑回归（纯 numpy，梯度下降 + L2；不引入 sklearn）
# ---------------------------------------------------------------------------
def fit_logistic(X, y, l2=1e-3, lr=0.35, iters=6000):
    n, d = X.shape

    # 标准化只用于优化过程，最终权重折算回原始尺度
    mu = X.mean(axis=0)
    sd = X.std(axis=0)
    sd[sd < 1e-9] = 1.0

    Z = np.hstack([np.ones((n, 1)), (X - mu) / sd])
    w = np.zeros(d + 1)

    pos = max(y.sum(), 1.0)
    neg = max(n - y.sum(), 1.0)
    w[0] = math.log(pos / neg)  # 用类别先验初始化截距，收敛更快

    for _ in range(iters):
        z = Z @ w
        p = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
        g = Z.T @ (p - y) / n
        g[1:] += l2 * w[1:]
        w -= lr * g

    # 折算回原始特征尺度：w_std . ((x-mu)/sd) = (w_std/sd) . x - (w_std/sd).mu
    a = w[1:] / sd
    b = w[0] - np.sum(w[1:] * mu / sd)
    return b, a


def metrics(X, y, b, a):
    z = b + X @ a
    p = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
    pred = (p >= 0.5).astype(np.int32)

    tp = int(np.sum((pred == 1) & (y == 1)))
    fp = int(np.sum((pred == 1) & (y == 0)))
    tn = int(np.sum((pred == 0) & (y == 0)))
    fn = int(np.sum((pred == 0) & (y == 1)))

    acc = (tp + tn) / max(len(y), 1)
    prec = tp / max(tp + fp, 1)
    rec = tp / max(tp + fn, 1)
    f1 = 2 * prec * rec / max(prec + rec, 1e-9)

    # 简易 AUC（秩和法）
    order = np.argsort(p)
    ranks = np.empty(len(p))
    ranks[order] = np.arange(1, len(p) + 1)
    n1, n0 = y.sum(), len(y) - y.sum()
    auc = (ranks[y == 1].sum() - n1 * (n1 + 1) / 2) / max(n1 * n0, 1)

    return dict(acc=acc, prec=prec, rec=rec, f1=f1, auc=auc,
                tp=tp, fp=fp, tn=tn, fn=fn)


def lead_time_minutes(meta, b, a, threshold=0.65):
    """
    检出提前量：模型首次越过阈值的时刻，比「肉眼可见霉变」早多少分钟。
    这个数字就是答辩时被追问的"提前多久"，必须能报出来，而且要能说清
    它是相对于什么基准（我们相对的是肉眼/扦样可确认的霉变）。
    """
    leads = []
    for s in meta:
        if not np.isfinite(s["visible"]):
            continue

        tvoc, co2 = s["tvoc"], s["co2"]
        minutes = np.arange(len(tvoc), dtype=np.float64)
        slope = slope_ppb_per_min(tvoc, minutes)

        # 与固件 CONFIRM_UP_SAMPLES 对齐：要求连续 2 个点越过阈值才算检出。
        # 不加大这个"持续性"约束，开门换气那种单点脉冲会被当成报警，
        # 算出来的提前量反而虚高——虚高的数字在答辩现场是负资产。
        hit = None
        streak = 0
        for i in range(len(tvoc)):
            f = featurize(s["t"][i], s["rh"][i], tvoc[i], co2[i],
                          s["baseline"], s["co2_base"])
            f[1] = vpd_clip(float(slope[i]) / max(s["baseline"], 1.0) * 60.0, -8.0, 8.0)
            z = b + np.dot(a, np.asarray(f))
            p = 1.0 / (1.0 + math.exp(-max(min(z, 30), -30)))
            streak = streak + 1 if p >= threshold else 0
            if streak >= 2:
                hit = i
                break

        if hit is None:
            continue
        leads.append(int(round(s["visible"])) - hit)

    return leads


# ---------------------------------------------------------------------------
#  输出 C 头文件
# ---------------------------------------------------------------------------
C_HEADER = """#pragma once
// ============================================================================
//  自动生成 —— 请勿手工编辑
//  由 tools/train_risk_model.py 生成
//
//  用法：把下面 6 个数替换到 firmware/include/risk_engine.h 里
//        RiskEngine 的默认权重，或通过串口/Web 写入 NVS（推荐，不用重烧固件）。
//
//  训练样本：{n_samples} 条，正例占比 {pos_ratio:.1%}
//  指标：acc={acc:.3f}  prec={prec:.3f}  rec={rec:.3f}  f1={f1:.3f}  auc={auc:.3f}
//  检出提前量中位数：{lead} 分钟
// ============================================================================

#define YIDUN_MODEL_B0     {b0:.5f}f
#define YIDUN_MODEL_W_VOC  {w0:.5f}f
#define YIDUN_MODEL_W_SLOPE {w1:.5f}f
#define YIDUN_MODEL_W_RH   {w2:.5f}f
#define YIDUN_MODEL_W_DEW  {w3:.5f}f
#define YIDUN_MODEL_W_CO2  {w4:.5f}f
"""


def main():
    ap = argparse.ArgumentParser(description="驿盾风险评分权重拟合")
    ap.add_argument("--csv", help="实测数据 CSV；不给则用合成数据")
    ap.add_argument("--runs", type=int, default=60, help="合成数据的时间序列条数")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-co2", action="store_true", help="按无 NDIR 的 4 特征配置训练")
    ap.add_argument("--out", default="model_weights.h")
    args = ap.parse_args()

    if args.csv:
        print(f"[1/3] 读取实测数据 {args.csv}")
        X, y, info = load_csv(args.csv)
        meta = None
        print(f"      样本 {len(y)} 条，正例占比 {y.mean():.1%}，"
              f"基线 {info['baseline']:.0f} ppb")
    else:
        print(f"[1/3] 生成合成数据（{args.runs} 条时间序列）")
        X, y, meta = build_dataset(n_runs=args.runs, seed=args.seed,
                                   with_co2=not args.no_co2)
        print(f"      样本 {len(y)} 条，正例占比 {y.mean():.1%}")

    if len(np.unique(y)) < 2:
        raise SystemExit("标签只有一类，无法训练。检查 label 列。")

    # 按时间序列切分：用前 70% 的 run 训练、后 30% 验证，避免同一条序列
    # 的相邻点同时出现在训练集和验证集里（那样指标会虚高，答辩一问就露）
    if meta is not None:
        n_train = int(len(meta) * 0.7)
        tr_idx, va_idx = [], []
        per_run = len(y) // len(meta)
        for i in range(len(meta)):
            rng_slice = slice(i * per_run, (i + 1) * per_run)
            (tr_idx if i < n_train else va_idx).extend(range(*rng_slice.indices(len(y))))
        Xtr, ytr = X[tr_idx], y[tr_idx]
        Xva, yva = X[va_idx], y[va_idx]
        meta_va = meta[n_train:]
        split_note = "按时间序列切分（70/30）"
    else:
        cut = int(len(y) * 0.7)
        Xtr, ytr, Xva, yva = X[:cut], y[:cut], X[cut:], y[cut:]
        meta_va = None
        split_note = "按时间顺序切分（70/30）"

    print(f"[2/3] 拟合逻辑回归　{split_note}　训练 {len(ytr)} / 验证 {len(yva)}")
    b, a = fit_logistic(Xtr, ytr)
    m_tr = metrics(Xtr, ytr, b, a)
    m_va = metrics(Xva, yva, b, a)

    print(f"      训练集  acc={m_tr['acc']:.3f}  f1={m_tr['f1']:.3f}  auc={m_tr['auc']:.3f}")
    print(f"      验证集  acc={m_va['acc']:.3f}  f1={m_va['f1']:.3f}  auc={m_va['auc']:.3f}")
    print(f"              prec={m_va['prec']:.3f}  rec={m_va['rec']:.3f}  "
          f"(tp={m_va['tp']} fp={m_va['fp']} tn={m_va['tn']} fn={m_va['fn']})")

    lead_med = 0
    if meta_va is not None:
        leads = lead_time_minutes(meta_va, b, a)
        if leads:
            lead_med = int(np.median(leads))
            print(f"      检出提前量  中位数 {lead_med} 分钟　"
                  f"（四分位 {int(np.percentile(leads,25))}–{int(np.percentile(leads,75))}）")

    print("[3/3] 权重")
    names = ["b0", "wVoc", "wSlope", "wRh", "wDew", "wCo2"]
    vals = [b, a[0], a[1], a[2], a[3], a[4]]
    for n, v in zip(names, vals):
        print(f"      {n:8s} = {v:+.5f}")

    header = C_HEADER.format(
        n_samples=len(y), pos_ratio=y.mean(),
        acc=m_va["acc"], prec=m_va["prec"], rec=m_va["rec"],
        f1=m_va["f1"], auc=m_va["auc"], lead=lead_med,
        b0=b, w0=a[0], w1=a[1], w2=a[2], w3=a[3], w4=a[4],
    )

    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True) if os.path.dirname(out) else None
    with open(out, "w", encoding="utf-8") as f:
        f.write(header)
    print(f"      已写出 {out}")

    print("\n提醒：合成数据只能证明【链路通】，不能证明【模型有效】。")
    print("      要写进答辩材料的指标，必须来自 --csv 的实测数据。")
    return 0


if __name__ == "__main__":
    # Windows 控制台默认 GBK，中文会变乱码；强制 UTF-8 输出
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
