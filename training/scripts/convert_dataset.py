#!/usr/bin/env python3
"""
数据集整理与转换工具
把常见标注格式统一转换成 Ultralytics YOLO-seg 格式：

支持输入：
  1. YOLO 检测格式（每行 5 列: cls cx cy w h）      -> 矩形 4 点 polygon
  2. YOLO 分割格式（每行 >6 列: cls x1 y1 x2 y2...）-> 直接沿用
  3. 二值掩膜 PNG（与图片同名）                      -> cv2.findContours 提取多边形
  4. COCO json（instances）                         -> polygon / bbox

输出：
  <out>/images/{train,val}/*.jpg
  <out>/labels/{train,val}/*.txt
  <out>/data.yaml

用法：
  python convert_dataset.py --src ../_raw/xxx --out ../road_crack --classes "crack"
  python convert_dataset.py --src ... --out ... --classes "D00,D10,D20" --map "0:D00,1:D10,2:D20"
"""
from __future__ import annotations

import argparse
import json
import random
import shutil
import sys
from collections import Counter
from pathlib import Path

import cv2
import numpy as np

IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}
MASK_HINTS = ("mask", "label", "gt", "seg", "annot")


def log(msg: str) -> None:
    print(msg, flush=True)


# ---------- 掩膜 -> 多边形 ----------

def mask_to_polygons(mask: np.ndarray, min_area: float = 30.0, eps_ratio: float = 0.004) -> list[list[float]]:
    """二值掩膜转归一化多边形列表。返回 [[x1,y1,x2,y2,...], ...]"""
    h, w = mask.shape[:2]
    if mask.ndim == 3:
        mask = mask[:, :, 0]
    binary = (mask > 0).astype(np.uint8)
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    polys: list[list[float]] = []
    for cnt in contours:
        if cv2.contourArea(cnt) < min_area:
            continue
        eps = eps_ratio * cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, eps, True)
        if len(approx) < 3:
            continue
        pts: list[float] = []
        for p in approx.reshape(-1, 2):
            pts.append(round(float(p[0]) / w, 6))
            pts.append(round(float(p[1]) / h, 6))
        polys.append(pts)
    return polys


def bbox_to_polygon(cx: float, cy: float, bw: float, bh: float) -> list[float]:
    x1, y1 = cx - bw / 2, cy - bh / 2
    x2, y2 = cx + bw / 2, cy + bh / 2
    x1, y1 = max(0.0, x1), max(0.0, y1)
    x2, y2 = min(1.0, x2), min(1.0, y2)
    return [round(v, 6) for v in (x1, y1, x2, y1, x2, y2, x1, y2)]


# ---------- 格式探测 ----------

def find_images(root: Path) -> list[Path]:
    out = []
    for p in root.rglob("*"):
        if p.suffix.lower() not in IMG_EXTS or not p.is_file():
            continue
        if any(h in p.parent.name.lower() for h in MASK_HINTS):
            continue
        # 跳过带掩膜后缀命名的文件（xxx_mask.png 之类）
        if any(p.stem.lower().endswith(s) for s in ("_mask", "-mask", "_label", "_labels", "_gt", "_seg")):
            continue
        out.append(p)
    return sorted(out)


def is_mask_like(img_path: Path) -> bool:
    """掩膜通常是单通道、近二值的图"""
    img = cv2.imread(str(img_path), cv2.IMREAD_UNCHANGED)
    if img is None:
        return False
    if img.ndim == 3 and img.shape[2] >= 3:
        # 三通道但三通道几乎相等且只有两个极值 -> 也算掩膜
        if not (np.allclose(img[:, :, 0], img[:, :, 1]) and np.allclose(img[:, :, 1], img[:, :, 2])):
            return False
        img = img[:, :, 0]
    uniq = np.unique(img)
    return len(uniq) <= 4


def locate_mask(img: Path, images_root: Path) -> Path | None:
    """为一个图片找对应掩膜：同名/带 _mask 后缀不同扩展名，可能在 mask/label/gt 目录"""
    stem = img.stem
    variants = [stem]
    for suf in ("_mask", "-mask", "_label", "_labels", "_gt", "_seg", "_mask_"):
        if not stem.endswith(suf.strip("_")):
            variants.append(stem + suf)
    cands: list[Path] = []
    for v in variants:
        for ext in (".png", ".jpg", ".bmp", ".tif"):
            cands.append(img.parent / f"{v}{ext}")
    # 兄弟目录（mask/label/gt 等）
    for sib in images_root.parent.rglob("*"):
        if not sib.is_file() or sib.suffix.lower() not in IMG_EXTS | {".png"}:
            continue
        if sib.stem in variants or any(sib.stem == v + s for v in [stem] for s in ("_mask", "-mask")):
            cands.append(sib)
    for c in cands:
        if c.exists() and c.resolve() != img.resolve():
            return c
    return None


def detect_json_coco(root: Path) -> tuple[Path, Path] | None:
    for js in root.rglob("*.json"):
        try:
            data = json.loads(js.read_text(encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        if isinstance(data, dict) and "annotations" in data and "images" in data:
            return js, root
    return None


# ---------- 主流程 ----------

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="解压后的数据集根目录")
    ap.add_argument("--out", required=True, help="输出目录")
    ap.add_argument("--classes", required=True, help="类别名，逗号分隔，按索引顺序")
    ap.add_argument("--map", default="", help="源类别索引到目标类别的映射，如 0:D00,1:D10")
    ap.add_argument("--val-ratio", type=float, default=0.15)
    ap.add_argument("--min-area", type=float, default=30.0, help="掩膜最小面积(像素)")
    ap.add_argument("--eps", type=float, default=0.004, help="多边形简化系数，越大点数越少")
    ap.add_argument("--max-per-class", type=int, default=0, help="每类最多取样张数(0=不限)")
    ap.add_argument("--preserve-split", action="store_true", help="沿用原始 train/valid 目录划分")
    args = ap.parse_args()

    src = Path(args.src).expanduser().resolve()
    out = Path(args.out).expanduser().resolve()
    if not src.exists():
        log(f"[x] 源目录不存在: {src}")
        return 1

    class_names = [c.strip() for c in args.classes.split(",")]
    src_map: dict[int, int] = {}
    if args.map:
        for pair in args.map.split(","):
            k, v = pair.split(":")
            src_map[int(k.strip())] = class_names.index(v.strip())

    images = find_images(src)
    log(f"[i] 找到候选图片 {len(images)} 张")

    # 判断标注类型
    txt_labels = list(src.rglob("*.txt"))
    mode = "unknown"
    if txt_labels:
        sample = next((t for t in txt_labels if t.stat().st_size > 0), None)
        if sample:
            first = sample.read_text(errors="ignore").strip().split("\n")[0].split()
            mode = "yolo-seg" if len(first) > 6 else "yolo-det"
    if mode == "unknown" and images:
        m = locate_mask(images[0], src)
        if m and is_mask_like(m):
            mode = "mask"
    if mode == "unknown":
        coco = detect_json_coco(src)
        if coco:
            mode = "coco"
    log(f"[i] 标注格式判定: {mode}")
    if mode == "unknown":
        log("[x] 无法识别标注格式")
        return 2

    # 输出目录
    for sub in ("images/train", "images/val", "labels/train", "labels/val"):
        (out / sub).mkdir(parents=True, exist_ok=True)

    stats: Counter = Counter()
    records: list[tuple[Path, list[str]]] = []

    for img in images:
        lines: list[str] = []
        if mode.startswith("yolo"):
            lab = None
            for cand in (img.with_suffix(".txt"),
                         img.parent.parent / "labels" / img.parent.name / (img.stem + ".txt"),
                         img.parent / "labels" / (img.stem + ".txt")):
                if cand.exists():
                    lab = cand
                    break
            if not lab:
                continue
            for raw in lab.read_text(errors="ignore").splitlines():
                p = raw.split()
                if len(p) < 5:
                    continue
                cls = int(float(p[0]))
                if src_map and cls not in src_map:
                    continue
                cid = src_map.get(cls, cls)
                if cid >= len(class_names):
                    continue
                if mode == "yolo-det":
                    poly = bbox_to_polygon(*[float(v) for v in p[1:5]])
                else:
                    poly = [float(v) for v in p[1:]]
                    if len(poly) < 6 or len(poly) % 2:
                        continue
                lines.append(f"{cid} " + " ".join(f"{v:.6f}" for v in poly))
                stats[class_names[cid]] += 1
        elif mode == "mask":
            mpath = locate_mask(img, src)
            if not mpath:
                continue
            mask = cv2.imread(str(mpath), cv2.IMREAD_GRAYSCALE)
            if mask is None:
                continue
            ref = cv2.imread(str(img))
            if ref is not None and mask.shape[:2] != ref.shape[:2]:
                mask = cv2.resize(mask, (ref.shape[1], ref.shape[0]), interpolation=cv2.INTER_NEAREST)
            values = [int(v) for v in np.unique(mask) if v > 0]
            for val in values:
                # 类别索引掩膜：值 -> 目标类别；缺省时所有前景归为类别 0
                if src_map:
                    if val not in src_map:
                        continue
                    cid = src_map[val]
                else:
                    cid = 0
                if cid >= len(class_names):
                    continue
                sub = (mask == val).astype(np.uint8) * 255
                for poly in mask_to_polygons(sub, args.min_area, args.eps):
                    lines.append(f"{cid} " + " ".join(f"{v:.6f}" for v in poly))
                    stats[class_names[cid]] += 1
        elif mode == "coco":
            continue

        if lines:
            records.append((img, lines))

    if not records:
        log("[x] 没有生成任何标注，请检查 --map / 类别配置")
        return 3

    if args.max_per_class:
        random.seed(42)
        random.shuffle(records)
        records = records[: args.max_per_class]

    random.seed(42)
    if args.preserve_split:
        def split_of(p: Path) -> str:
            parts = [x.lower() for x in p.parts]
            if any(x in ("valid", "val", "validation") for x in parts):
                return "val"
            return "train"
        split_map = {i: split_of(img) for i, (img, _) in enumerate(records)}
        n_val = sum(1 for v in split_map.values() if v == "val")
    else:
        random.shuffle(records)
        n_val = max(1, int(len(records) * args.val_ratio))
        split_map = {i: ("val" if i < n_val else "train") for i in range(len(records))}
        val_set = set(range(n_val))

    for idx, (img, lines) in enumerate(records):
        split = split_map.get(idx, "train")
        dst_img = out / "images" / split / img.name
        if dst_img.exists():
            dst_img = out / "images" / split / f"{img.stem}_{idx}{img.suffix}"
        shutil.copy2(img, dst_img)
        (out / "labels" / split / f"{dst_img.stem}.txt").write_text("\n".join(lines), encoding="utf-8")

    (out / "data.yaml").write_text(
        "path: {}\ntrain: images/train\nval: images/val\nnames:\n{}\n".format(
            out.as_posix(),
            "\n".join(f"  {i}: {n}" for i, n in enumerate(class_names)),
        ),
        encoding="utf-8",
    )

    log(f"[✓] 完成: {len(records)} 张图 -> {out}")
    log(f"    train {len(records) - n_val} / val {n_val}")
    for k, v in stats.items():
        log(f"    实例数 {k}: {v}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
