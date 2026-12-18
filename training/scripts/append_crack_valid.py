"""把 fcakyon/crack-instance-segmentation 的 valid 划分追加进已构建的 seg 数据集。

背景：首次构建交付集时 valid.zip 尚未解压，导致该划分（73 张近景沥青裂缝）被漏掉。
本脚本只做增量追加，不删除任何已有文件，因此可以安全地在已生成的交付目录上运行。

用法：
    python training/scripts/append_crack_valid.py \
        --src datasets/_raw/hf/fcakyon_crack_inst_seg/data/valid \
        --delivery datasets/delivery/seg_4cls \
        --val-ratio 0.15
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
from pathlib import Path

import cv2
import numpy as np

CLASSES = ["D00", "D10", "D20", "D40"]
CLS_ID = {c: i for i, c in enumerate(CLASSES)}


def coco_polygons(seg) -> list[list[float]]:
    if isinstance(seg, list) and seg and isinstance(seg[0], list):
        return [[float(v) for v in p] for p in seg if len(p) >= 6 and len(p) % 2 == 0]
    return []


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="COCO 划分目录（含 _annotations.coco.json）")
    ap.add_argument("--delivery", required=True, help="已构建的 seg_4cls 目录")
    ap.add_argument("--val-ratio", type=float, default=0.15)
    ap.add_argument("--min-area", type=float, default=200.0, help="多边形最小像素面积")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    src = Path(args.src)
    root = Path(args.delivery)
    coco_json = src / "_annotations.coco.json"
    if not coco_json.exists():
        print(f"缺少标注文件: {coco_json}")
        return 1

    data = json.loads(coco_json.read_text(encoding="utf-8"))
    imgs = {im["id"]: im for im in data.get("images", [])}
    per_img: dict[int, list[list[float]]] = {}

    for ann in data.get("annotations", []):
        if ann.get("iscrowd"):
            continue
        im = imgs.get(ann.get("image_id"))
        if not im:
            continue
        w, h = float(im["width"]), float(im["height"])
        for poly in coco_polygons(ann.get("segmentation")):
            pts = [[poly[i] / w, poly[i + 1] / h] for i in range(0, len(poly), 2)]
            pts = [[min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)] for x, y in pts]
            if len(pts) < 3:
                continue
            # 面积过小的多边形是噪声，丢弃
            arr = np.array(pts, dtype=np.float64)
            x, y = arr[:, 0] * w, arr[:, 1] * h
            area = 0.5 * abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1)))
            if area < args.min_area:
                continue
            per_img.setdefault(im["id"], []).append([float(CLS_ID["D00"])] + [c for p in pts for c in p])

    if not per_img:
        print("没有可追加的标注")
        return 0

    ids = sorted(per_img.keys())
    rng = random.Random(args.seed)
    rng.shuffle(ids)
    n_val = max(1, int(len(ids) * args.val_ratio))
    val_ids = set(ids[:n_val])

    added = {"train": 0, "val": 0}
    inst = 0
    skipped = 0
    for iid in ids:
        im = imgs[iid]
        s = src / im["file_name"]
        if not s.exists():
            skipped += 1
            continue
        if cv2.imread(str(s)) is None:
            skipped += 1
            continue
        split = "val" if iid in val_ids else "train"
        name = f"valid_{Path(im['file_name']).name}"
        dst_img = root / "images" / split / name
        dst_lbl = root / "labels" / split / (Path(name).stem + ".txt")
        dst_img.parent.mkdir(parents=True, exist_ok=True)
        dst_lbl.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(s, dst_img)
        lines = per_img[iid]
        body = "\n".join(
            " ".join(f"{v:.6f}" if j else str(int(v)) for j, v in enumerate(l)) for l in lines
        )
        dst_lbl.write_text(body + "\n", encoding="utf-8")
        added[split] += 1
        inst += len(lines)

    print(f"追加完成: train +{added['train']} / val +{added['val']} 张, D00 实例 +{inst}, 跳过 {skipped}")
    print(f"当前总数: train {len(list((root/'images'/'train').iterdir()))} / val {len(list((root/'images'/'val').iterdir()))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
