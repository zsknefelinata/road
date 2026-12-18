"""类别均衡：把 D00 的标注实例数压到与 D40 接近，生成新数据集目录。

策略说明（为什么不是简单删图）：
- mobile_seg 里 D00 图与 D40 图完全不重叠，删 D00 标注 = 删整张图，
  430 张会直接掉到 207 张，D00 的图像多样性受损。
- 因此改为「每张 D00 图只保留 1 个实例」：保留全部 281 张 D00 图的场景多样性，
  同时把 D00 实例数从 1019 压到 281，与 D40 的 207 基本同量级（1.36:1）。
- 验证集（val）原样保留，保证与上一轮 ep14 的指标可比。

用法：
  python training/scripts/balance_classes.py
  python training/scripts/balance_classes.py --per-image 1 --seed 42
"""
from __future__ import annotations

import argparse
import json
import os
import random
import shutil
from collections import Counter
from pathlib import Path

SRC = Path("datasets/mobile_seg")
DST = Path("datasets/mobile_seg_bal")
CLASSES = ["D00", "D40"]


def poly_area(vals: list[str]) -> float:
    """多边形面积（鞋带公式，归一化坐标）。"""
    pts = [(float(vals[i]), float(vals[i + 1])) for i in range(0, len(vals) - 1, 2)]
    if len(pts) < 3:
        return 0.0
    s = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def parse_line(line: str) -> tuple[str, list[str], float]:
    parts = line.split()
    cls = parts[0]
    vals = parts[1:]
    return cls, vals, poly_area(vals)


def link_or_copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        return
    try:
        os.link(src, dst)  # 同盘硬链接，零额外磁盘占用
    except OSError:
        shutil.copy2(src, dst)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(SRC))
    ap.add_argument("--dst", default=str(DST))
    ap.add_argument("--src-cls", type=int, default=0, help="要削减的类别索引（D00）")
    ap.add_argument("--keep-cls", type=int, default=1, help="要保护/全量保留的类别索引（D40）")
    ap.add_argument("--per-image", type=int, default=1, help="每张图最多保留多少个削减类别实例")
    ap.add_argument("--drop-empty", action="store_true", help="削减后无标注的图直接丢弃（默认保留为背景图）")
    ap.add_argument("--rewrite", action="store_true", help="目标目录已存在时清空重建")
    ap.add_argument("--splits", default="train", help="要均衡的 split，逗号分隔；其余 split 原样复制")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    src, dst = Path(args.src).resolve(), Path(args.dst).resolve()
    if not src.exists():
        print(f"[x] 源数据集不存在: {src}")
        return 1
    if dst.exists():
        if not args.rewrite:
            print(f"[x] 目标已存在: {dst}（加 --rewrite 重建）")
            return 1
        shutil.rmtree(dst)

    rng = random.Random(args.seed)
    stats = {}
    balanced = {s.strip() for s in args.splits.split(",") if s.strip()}

    for split in ("train", "val"):
        img_dir, lbl_dir = src / "images" / split, src / "labels" / split
        if not lbl_dir.exists():
            continue

        # 不在均衡名单里的 split：原样复制，保证验证集与历史指标可比
        if split not in balanced:
            n = 0
            for lbl in sorted(lbl_dir.glob("*.txt")):
                out_lbl = dst / "labels" / split / lbl.name
                out_lbl.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(lbl, out_lbl)
                for ext in (".jpg", ".jpeg", ".png", ".bmp", ".JPG"):
                    p = img_dir / (lbl.stem + ext)
                    if p.exists():
                        link_or_copy(p, dst / "images" / split / p.name)
                        break
                n += 1
            stats[split] = {"images": n, "note": "原样复制，未做均衡"}
            continue

        cnt_before, cnt_after = Counter(), Counter()
        n_img = n_bg = 0
        n_trim = 0
        dropped = 0

        for lbl in sorted(lbl_dir.glob("*.txt")):
            lines = [l for l in lbl.read_text(encoding="utf-8").splitlines() if l.strip()]
            if not lines:
                continue
            parsed = [parse_line(l) for l in lines]
            for cls, _, _ in parsed:
                cnt_before[cls] += 1

            # 削减类实例按面积从大到小取前 N（保留更完整、更可学的目标），再打乱避免固定偏好
            target, others = [], []
            for cls, vals, area in parsed:
                (target if cls == str(args.src_cls) else others).append((area, cls, vals))
            target.sort(key=lambda t: t[0], reverse=True)
            if len(target) > args.per_image:
                n_trim += len(target) - args.per_image
                target = target[: args.per_image]

            kept = others + target
            if not kept:
                if args.drop_empty:
                    dropped += 1
                    continue
                # 保留为背景图（负样本），可以抑制误检
                n_bg += 1

            # 写回标签
            out_lbl = dst / "labels" / split / lbl.name
            out_lbl.parent.mkdir(parents=True, exist_ok=True)
            body = "\n".join(f"{c} " + " ".join(v) for _, c, v in kept)
            out_lbl.write_text(body + ("\n" if body else ""), encoding="utf-8")
            for _, cls, _ in kept:
                cnt_after[cls] += 1

            # 图片
            for ext in (".jpg", ".jpeg", ".png", ".bmp", ".JPG"):
                p = img_dir / (lbl.stem + ext)
                if p.exists():
                    link_or_copy(p, dst / "images" / split / p.name)
                    break
            n_img += 1

        stats[split] = {
            "images": n_img,
            "background_images": n_bg,
            "dropped_images": dropped,
            "trimmed_instances": n_trim,
            "instances_before": dict(cnt_before),
            "instances_after": dict(cnt_after),
        }

    # data.yaml（绝对路径，避免 ultralytics 解析歧义）
    names = "\n".join(f"  {i}: {n}" for i, n in enumerate(CLASSES))
    (dst / "data.yaml").write_text(
        f"path: {dst.as_posix()}\n"
        f"train: images/train\n"
        f"val: images/val\n"
        f"names:\n{names}\n",
        encoding="utf-8",
    )

    print(json.dumps(stats, ensure_ascii=False, indent=2))
    tr = stats.get("train", {})
    b, a = tr.get("instances_before", {}), tr.get("instances_after", {})
    d00b, d40b = b.get("0", 0), b.get("1", 0)
    d00a, d40a = a.get("0", 0), a.get("1", 0)
    print(f"\n[train] D00 {d00b} → {d00a}   D40 {d40b} → {d40a}   "
          f"比例 {d00b / max(d40b, 1):.2f}:1 → {d00a / max(d40a, 1):.2f}:1")
    print(f"[✓] 输出目录: {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
