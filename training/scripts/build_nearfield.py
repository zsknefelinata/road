"""构建「手机拍照 / 近景俯拍」场景的实例分割数据集。

学长的核心要求：不要矩形框，必须沿病害轮廓描出多边形掩膜，才能算面积。
因此本脚本只接受**带掩膜的来源**，并且只收近景俯拍的影像（排除无人机正射）。

支持两类输入：
  1) COCO 多边形标注（Roboflow 导出，如 keremberke/pothole、fcakyon/crack）
  2) 二值掩膜（image + mask 配对，如 Crack500 / DeepCrack）

输出 YOLO-seg 格式，类别 0=D00 裂缝，1=D40 坑槽。

用法：
    python training/scripts/build_nearfield.py \
        --coco datasets/_raw/hf/keremberke_pothole_seg:D40 \
        --coco datasets/_raw/hf/fcakyon_crack_inst_seg/data:D00 \
        --mask datasets/_raw/hf/crack500_deepcrack:D00 \
        --out datasets/nearfield_seg
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
from collections import Counter, defaultdict
from pathlib import Path

import cv2
import numpy as np

CLASSES = ["D00", "D40"]          # 近景场景下仅这两种有公开掩膜数据
CLS_ID = {c: i for i, c in enumerate(CLASSES)}
IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
MASK_HINTS = ("mask", "label", "gt", "annot", "seg", "crack")


def mask_to_polygons(mask: np.ndarray, min_area: float = 60.0, eps_ratio: float = 0.004) -> list[list[float]]:
    """二值/索引掩膜 → 归一化多边形列表。"""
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
        approx = cv2.approxPolyDP(cnt, eps, True).reshape(-1, 2)
        if len(approx) < 3:
            continue
        poly: list[float] = []
        for x, y in approx:
            poly.extend([min(max(float(x) / w, 0.0), 1.0), min(max(float(y) / h, 0.0), 1.0)])
        if len(poly) >= 6:
            polys.append(poly)
    return polys


def coco_polygons(seg) -> list[list[float]]:
    if isinstance(seg, list) and seg and isinstance(seg[0], list):
        return [[float(v) for v in p] for p in seg if len(p) >= 6 and len(p) % 2 == 0]
    return []


def add_coco_root(root: Path, cls: str, items: list[tuple[Path, list[str]]], stats: Counter) -> None:
    """遍历一个 COCO 数据根目录下所有 _annotations.coco.json。"""
    for cj in sorted(root.rglob("_annotations.coco.json")):
        data = json.loads(cj.read_text(encoding="utf-8"))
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
                pts = [[poly[i] / w, poly[i + 1] / h] for i in range(0, len(poly) - 1, 2)]
                pts = [[min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)] for x, y in pts]
                if len(pts) < 3:
                    continue
                per_img.setdefault(im["id"], []).append(
                    [float(CLS_ID[cls])] + [c for p in pts for c in p]
                )
        for iid, lines in per_img.items():
            im = imgs[iid]
            src = cj.parent / im["file_name"]
            if not src.exists() or cv2.imread(str(src)) is None:
                stats["跳过(图缺失/损坏)"] += 1
                continue
            tag = cj.parent.name
            items.append((src, [f"{tag}|{src.stem}"] + ["\t".join(str(v) for v in l) for l in lines]))
            stats[cls] += len(lines)


def pair_mask_dirs(root: Path) -> list[tuple[Path, Path]]:
    """在 root 下找出 (图片, 掩膜) 配对。

    优先按「同一父目录下的 images 目录 + 掩膜目录」成对匹配（Crack500/DeepCrack 是
    images/ 与 cracks/ 并列），这样不同数据集的同名文件不会互相覆盖。
    找不到 images 目录时退回全局 stem 索引。
    """
    pairs: list[tuple[Path, Path]] = []
    image_dir_names = {"images", "image", "imgs", "img", "original", "origin"}
    for idir in [p for p in root.rglob("*") if p.is_dir() and p.name.lower() in image_dir_names]:
        parent = idir.parent
        mdirs = [
            d for d in parent.iterdir()
            if d.is_dir() and d != idir and any(h in d.name.lower() for h in MASK_HINTS)
        ]
        if not mdirs:
            continue
        mdir = mdirs[0]
        mindex = {p.stem: p for p in mdir.rglob("*") if p.is_file() and p.suffix.lower() in IMG_EXTS}
        for ip in idir.rglob("*"):
            if not ip.is_file() or ip.suffix.lower() not in IMG_EXTS:
                continue
            mp = mindex.get(ip.stem)
            if mp and mp.resolve() != ip.resolve():
                pairs.append((ip, mp))
    if pairs:
        return pairs

    # 退回：全局 stem 索引
    imgs: dict[str, Path] = {}
    masks: dict[str, Path] = {}
    for p in root.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in IMG_EXTS:
            continue
        looks_mask = any(h in p.parent.name.lower() for h in MASK_HINTS) or p.stem.lower().endswith(
            ("_mask", "_gt", "_label")
        )
        key = p.stem.replace("_mask", "").replace("_gt", "").replace("_label", "")
        if looks_mask:
            masks[key] = p
        elif key not in masks:
            imgs[key] = p
    return [(ip, masks[k]) for k, ip in imgs.items() if k in masks]


def add_mask_root(root: Path, cls: str, items: list[tuple[Path, list[str]]], stats: Counter,
                  min_area: float) -> None:
    pairs = pair_mask_dirs(root)
    paired = 0
    for ip, mp in pairs:
        img = cv2.imread(str(ip))
        m = cv2.imread(str(mp), cv2.IMREAD_UNCHANGED)
        if img is None or m is None:
            stats["跳过(读取失败)"] += 1
            continue
        if m.shape[:2] != img.shape[:2]:
            m = cv2.resize(m, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST)
        polys = mask_to_polygons(m, min_area=min_area)
        if not polys:
            stats["跳过(无有效掩膜)"] += 1
            continue
        lines = [[float(CLS_ID[cls])] + p for p in polys]
        # 用 数据集名_划分名_文件名 做唯一前缀，避免不同来源同名
        try:
            rel = ip.relative_to(root)
            tag = "_".join(rel.parts[:2]) if len(rel.parts) > 2 else rel.parts[0]
        except ValueError:
            tag = root.name
        tag = "".join(ch if ch.isalnum() else "-" for ch in tag)
        items.append((ip, [f"{tag}|{ip.stem}"] + ["\t".join(str(v) for v in l) for l in lines]))
        stats[cls] += len(lines)
        paired += 1
    print(f"  掩膜配对成功 {paired} 张 / 候选 {len(pairs)} 对")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--coco", action="append", default=[], help="根目录:类别，如 path:D40")
    ap.add_argument("--mask", action="append", default=[], help="根目录:类别，如 path:D00")
    ap.add_argument("--out", required=True)
    ap.add_argument("--val-ratio", type=float, default=0.15)
    ap.add_argument("--min-area", type=float, default=60.0, help="多边形最小面积(像素)")
    ap.add_argument("--max-per-class", type=int, default=0, help="每类最多图片数(0=不限)")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    out = Path(args.out)
    if out.exists():
        print(f"输出目录已存在，为避免覆盖，请换一个 --out：{out}")
        return 1

    items: list[tuple[Path, list[str]]] = []
    stats: Counter = Counter()

    for spec in args.coco:
        root_s, _, cls = spec.rpartition(":")
        if cls not in CLS_ID:
            print(f"未知类别 {cls}")
            return 1
        root = Path(root_s)
        if not root.exists():
            print(f"跳过不存在的目录 {root}")
            continue
        print(f"[COCO] {root} → {cls}")
        add_coco_root(root, cls, items, stats)

    for spec in args.mask:
        root_s, _, cls = spec.rpartition(":")
        if cls not in CLS_ID:
            print(f"未知类别 {cls}")
            return 1
        root = Path(root_s)
        if not root.exists():
            print(f"跳过不存在的目录 {root}")
            continue
        print(f"[MASK] {root} → {cls}")
        add_mask_root(root, cls, items, stats, args.min_area)

    if not items:
        print("没有收集到任何样本")
        return 1

    # 按类别限制图片数，避免某一大来源淹没全部
    if args.max_per_class > 0:
        by_cls: dict[str, list] = defaultdict(list)
        for it in items:
            first = it[1][1].split("\t")[0]
            by_cls[CLASSES[int(float(first))]].append(it)
        kept = []
        rng = random.Random(args.seed)
        for c, lst in by_cls.items():
            rng.shuffle(lst)
            kept.extend(lst[: args.max_per_class])
        items = kept

    rng = random.Random(args.seed)
    rng.shuffle(items)
    n_val = max(1, int(len(items) * args.val_ratio))
    for split in ("train", "val"):
        (out / "images" / split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / split).mkdir(parents=True, exist_ok=True)

    used: set[str] = set()
    inst = Counter()
    for idx, (src, rows) in enumerate(items):
        split = "val" if idx < n_val else "train"
        tag, stem = rows[0].split("|", 1)
        name = f"{tag}_{stem}"
        if name in used:
            name = f"{tag}_{idx}_{stem}"
        used.add(name)
        dst = out / "images" / split / (name + src.suffix.lower())
        shutil.copy2(src, dst)
        body_lines = []
        for row in rows[1:]:
            vals = [float(v) for v in row.split("\t")]
            cid = int(vals[0])
            inst[CLASSES[cid]] += 1
            body_lines.append(
                " ".join(f"{v:.6f}" if j else str(int(v)) for j, v in enumerate(vals))
            )
        (out / "labels" / split / (name + ".txt")).write_text("\n".join(body_lines) + "\n", encoding="utf-8")

    yaml_lines = [
        "# 近景（手机拍照）路面病害实例分割数据集",
        f"path: {out.as_posix()}",
        "train: images/train",
        "val: images/val",
        f"nc: {len(CLASSES)}",
        "names:",
    ] + [f"  {i}: {c}" for i, c in enumerate(CLASSES)]
    (out / "data.yaml").write_text("\n".join(yaml_lines) + "\n", encoding="utf-8")

    tr = len(list((out / "images" / "train").iterdir()))
    va = len(list((out / "images" / "val").iterdir()))
    manifest = {
        "classes": CLASSES,
        "class_names": {"D00": "裂缝 crack", "D40": "坑槽 pothole"},
        "images": {"train": tr, "val": va, "total": tr + va},
        "instances": dict(inst),
        "skipped": {k: v for k, v in stats.items() if "跳过" in k},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"\n完成 → {out}")
    print(f"  train {tr} / val {va}，实例 {dict(inst)}")
    print(f"  跳过 {manifest['skipped']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
