#!/usr/bin/env python3
"""对照实验：同一张图、同一个权重，左边只画矩形框，右边只画掩膜轮廓。

用途：向学长/甲方说明"分割模型输出的是轮廓，不是正方形"。
注意：训练进行中运行会抢 CPU，建议 OMP_NUM_THREADS 限制线程数。

用法:
  python training/scripts/compare_box_vs_mask.py \
      --model /tmp/probe_last.pt --source datasets/mobile_seg/images/val --limit 4
"""
import argparse
import os
import random
from pathlib import Path

os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parents[2] / ".ultralytics"))

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parents[2]


def label_bar(img: np.ndarray, text: str) -> np.ndarray:
    """在图片顶部压一条半透明标题栏"""
    bar = img.copy()
    cv2.rectangle(bar, (0, 0), (img.shape[1], 44), (20, 20, 24), -1)
    out = cv2.addWeighted(bar, 0.78, img, 0.22, 0)
    cv2.putText(out, text, (14, 31), cv2.FONT_HERSHEY_SIMPLEX, 0.95, (255, 255, 255), 2, cv2.LINE_AA)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--source", required=True, help="图片文件或目录")
    ap.add_argument("--limit", type=int, default=4)
    ap.add_argument("--conf", type=float, default=0.15)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--out", default=str(ROOT / "training/viz/box_vs_mask.jpg"))
    args = ap.parse_args()

    src = Path(args.source)
    if src.is_dir():
        imgs = sorted([p for p in src.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png")])
        random.seed(0)
        imgs = random.sample(imgs, min(args.limit, len(imgs)))
    else:
        imgs = [src]

    model = YOLO(args.model)
    print(f"[info] model classes: {model.names}")

    rows = []
    for p in imgs:
        r = model(str(p), conf=args.conf, imgsz=args.imgsz, verbose=False, device="cpu")[0]
        n_mask = 0 if r.masks is None else len(r.masks)
        n_box = 0 if r.boxes is None else len(r.boxes)
        print(f"[info] {p.name}: boxes={n_box} masks={n_mask}")

        base = r.orig_img.copy()
        # 左：只画矩形框
        left = label_bar(r.plot(boxes=True, masks=False, labels=False, conf=False), "BBOX ONLY  (rectangle)")
        # 右：只画掩膜轮廓
        right = label_bar(r.plot(boxes=False, masks=True, labels=False, conf=False), "MASK POLYGON  (contour)")
        pair = np.hstack([left, right])

        # 统计面积，说明"框面积不等于病害面积"
        if n_mask and n_box:
            box_areas = r.boxes.xyxy.cpu().numpy()
            for i in range(n_mask):
                x1, y1, x2, y2 = box_areas[i]
                ba = float((x2 - x1) * (y2 - y1))
                ma = float(np.sum(r.masks.data[i].cpu().numpy() > 0.5))
                ratio = ma / ba * 100 if ba else 0
                print(f"       obj{i}: box_area={ba:.0f}px²  mask_area={ma:.0f}px²  掩膜/框={ratio:.1f}%")
        rows.append(pair)

    if not rows:
        print("[warn] 没有可用的图")
        return

    w = min(r.shape[1] for r in rows)
    rows = [cv2.resize(r, (w, int(r.shape[0] * w / r.shape[1]))) for r in rows]
    sheet = np.vstack(rows)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), sheet)
    print(f"[ok] 对照图已保存: {out}  ({sheet.shape[1]}x{sheet.shape[0]})")


if __name__ == "__main__":
    main()
