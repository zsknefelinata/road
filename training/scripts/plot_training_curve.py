#!/usr/bin/env python3
"""把两阶段训练的逐轮指标画成曲线，用于给他人说明训练过程。"""
import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "training" / "viz" / "training_curve.png"

# 中文字体：Windows 自带黑体，避免方块
for name in ("Microsoft YaHei", "SimHei", "DengXian"):
    if any(f.name == name for f in font_manager.fontManager.ttflist):
        plt.rcParams["font.family"] = name
        break
plt.rcParams["axes.unicode_minus"] = False


def load(run: str):
    rows = list(csv.DictReader(open(ROOT / "training/runs" / run / "results.csv")))
    ep = [int(r["epoch"]) for r in rows]
    m50 = [float(r["metrics/mAP50(M)"]) for r in rows]
    m95 = [float(r["metrics/mAP50-95(M)"]) for r in rows]
    b50 = [float(r["metrics/mAP50(B)"]) for r in rows]
    return ep, m50, m95, b50


s1 = load("mobile_seg_D00_D40")
s2 = load("mobile_seg_bal")

fig, axes = plt.subplots(1, 2, figsize=(13, 4.6), dpi=150)

ax = axes[0]
ax.plot(s1[0], s1[1], "o-", color="#2E86DE", label="阶段1 全量 D00：mask mAP50")
ax.plot(s1[0], s1[3], "s--", color="#54A0FF", alpha=0.75, label="阶段1 全量 D00：box mAP50")
ax.plot(s1[0], s1[2], "^-", color="#EE5A24", label="阶段1 全量 D00：mask mAP50-95")
ax.set_xlabel("epoch")
ax.set_ylabel("mAP")
ax.set_title("阶段1：全量 D00（1019 实例）从零训 14 轮")
ax.grid(alpha=0.25)
ax.legend(fontsize=8, loc="lower right")

ax = axes[1]
ax.plot(s2[0], s2[1], "o-", color="#10AC84", label="阶段2 均衡版：mask mAP50")
ax.plot(s2[0], s2[3], "s--", color="#1DD1A1", alpha=0.75, label="阶段2 均衡版：box mAP50")
ax.plot(s2[0], s2[2], "^-", color="#EE5A24", label="阶段2 均衡版：mask mAP50-95")
ax.axhline(0.6823, color="#2E86DE", ls=":", lw=1, label="阶段1 末 mask mAP50 = 0.682")
ax.annotate("ep11 最佳 0.6232", xy=(11, 0.6232), xytext=(6.2, 0.658),
            arrowprops=dict(arrowstyle="->", color="#10AC84"), color="#10AC84", fontsize=9)
ax.set_xlabel("epoch")
ax.set_ylabel("mAP")
ax.set_title("阶段2：均衡集（D00 1019→281）微调 12 轮")
ax.grid(alpha=0.25)
ax.legend(fontsize=8, loc="lower right")

fig.suptitle("路面病害 2 类分割模型训练曲线（CPU，batch 8，imgsz 640）", fontsize=12)
fig.tight_layout()
fig.savefig(OUT, bbox_inches="tight")
print(f"saved {OUT}")
