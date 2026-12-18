#!/usr/bin/env python3
"""
把多个公开路面病害数据集整合成两套标准 YOLO 数据集，交付给训练方。

产出：
  <out>/seg_4cls/   实例分割（带多边形掩膜），类别 D00/D10/D20/D40
  <out>/det_4cls/   目标检测（只有框），类别 D00/D10/D20/D40

来源与类别映射（关键，各数据集类别体系不同）：
  road_crack   : YOLO-seg，本地已转换，0=D00 1=D20
  pothole_coco : COCO-seg，单类 pothole -> D40
  crack_inst   : COCO-seg，单类 crack   -> D00（实例分割标注以线状裂缝为主）
  rdd2022      : YOLO-det，ashmeera 版 6 类 -> 取 D00/D10/D20/D40，丢弃 Block crack / Repair

用法：
  python build_delivery.py --out datasets/delivery
"""
from __future__ import annotations

import argparse
import json
import random
import shutil
from pathlib import Path

import cv2
import numpy as np

# 统一类别（顺序即模型输出索引）
CLASSES = ["D00", "D10", "D20", "D40"]
CLS_ID = {c: i for i, c in enumerate(CLASSES)}
IMPORT_NAMES = {
    "D00": "纵向裂缝 longitudinal_crack",
    "D10": "横向裂缝 transverse_crack",
    "D20": "龟裂 alligator_crack",
    "D40": "坑槽 pothole",
}


def ensure(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def write_yaml(root: Path, task: str) -> None:
    lines = [
        f"# {task} 数据集：路面病害 4 类（D00/D10/D20/D40）",
        f"path: {root.as_posix()}",
        "train: images/train",
        "val: images/val",
        f"nc: {len(CLASSES)}",
        "names:",
    ]
    lines += [f"  {i}: {c}" for i, c in enumerate(CLASSES)]
    (root / "data.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def coco_polygons(seg) -> list[list[float]]:
    """COCO segmentation 可能是多边形列表或 RLE，这里只处理多边形。"""
    if isinstance(seg, list) and seg and isinstance(seg[0], list):
        out = []
        for poly in seg:
            if len(poly) >= 6 and len(poly) % 2 == 0:
                out.append([float(v) for v in poly])
        return out
    return []


def add_coco(src_root: Path, coco_json: Path, class_to: str, dst_img: Path, dst_lbl: Path,
             stats: dict) -> None:
    """把一个 COCO 标注文件转成 YOLO-seg 标签。"""
    data = json.loads(coco_json.read_text(encoding="utf-8"))
    cats = {c["id"]: c["name"].lower() for c in data.get("categories", [])}
    imgs = {im["id"]: im for im in data.get("images", [])}
    per_img: dict[int, list[list[float]]] = {}

    for ann in data.get("annotations", []):
        if ann.get("iscrowd"):
            continue
        cat = cats.get(ann.get("category_id"), "")
        if not cat:
            continue
        im = imgs.get(ann.get("image_id"))
        if not im:
            continue
        w, h = float(im["width"]), float(im["height"])
        for poly in coco_polygons(ann.get("segmentation")):
            pts = [[poly[i] / w, poly[i + 1] / h] for i in range(0, len(poly), 2)]
            pts = [[min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)] for x, y in pts]
            per_img.setdefault(im["id"], []).append([float(CLS_ID[class_to])] + [c for p in pts for c in p])

    for iid, lines in per_img.items():
        im = imgs[iid]
        src = src_root / im["file_name"]
        if not src.exists():
            continue
        name = f"{coco_json.parent.name}_{Path(im['file_name']).name}"
        shutil.copy2(src, dst_img / name)
        body = "\n".join(" ".join(f"{v:.6f}" if j else str(int(v)) for j, v in enumerate(l)) for l in lines)
        (dst_lbl / (Path(name).stem + ".txt")).write_text(body + "\n", encoding="utf-8")
        stats[class_to] = stats.get(class_to, 0) + len(lines)


def add_yolo_seg(src_root: Path, mapping: dict[int, str], dst_img: Path, dst_lbl: Path,
                 stats: dict, prefix: str) -> None:
    """复制现成的 YOLO-seg 数据集并按 mapping 重映射类别。"""
    for split in ("train", "val"):
        idir = src_root / "images" / split
        ldir = src_root / "labels" / split
        if not idir.exists():
            continue
        for img in idir.iterdir():
            if img.suffix.lower() not in (".jpg", ".jpeg", ".png", ".bmp"):
                continue
            lbl = ldir / (img.stem + ".txt")
            if not lbl.exists():
                continue
            out_lines = []
            for line in lbl.read_text(encoding="utf-8").splitlines():
                p = line.split()
                if len(p) < 7:
                    continue
                old = int(float(p[0]))
                if old not in mapping:
                    continue
                new = CLS_ID[mapping[old]]
                out_lines.append(" ".join([str(new)] + p[1:]))
                stats[mapping[old]] = stats.get(mapping[old], 0) + 1
            if not out_lines:
                continue
            name = f"{prefix}_{img.name}"
            shutil.copy2(img, dst_img / name)
            (dst_lbl / (Path(name).stem + ".txt")).write_text("\n".join(out_lines) + "\n", encoding="utf-8")


def add_yolo_det(src_root: Path, mapping: dict[int, str], dst_img: Path, dst_lbl: Path,
                 stats: dict, prefix: str) -> None:
    """复制 YOLO-det 数据集（5 字段框）并按 mapping 重映射类别。"""
    for img in (src_root / "images").iterdir():
        if img.suffix.lower() not in (".jpg", ".jpeg", ".png", ".bmp"):
            continue
        lbl = src_root / "labels" / (img.stem + ".txt")
        if not lbl.exists():
            continue
        out_lines = []
        for line in lbl.read_text(encoding="utf-8").splitlines():
            p = line.split()
            if len(p) != 5:
                continue
            old = int(float(p[0]))
            if old not in mapping:
                continue
            out_lines.append(" ".join([str(CLS_ID[mapping[old]])] + p[1:]))
            stats[mapping[old]] = stats.get(mapping[old], 0) + 1
        if not out_lines:
            continue
        name = f"{prefix}_{img.name}"
        shutil.copy2(img, dst_img / name)
        (dst_lbl / (Path(name).stem + ".txt")).write_text("\n".join(out_lines) + "\n", encoding="utf-8")


def add_coco_as_det(src_root: Path, coco_json: Path, class_to: str, dst_img: Path, dst_lbl: Path,
                    stats: dict) -> None:
    """把 COCO 多边形标注压成外接框，补充进检测数据集（掩膜数据也能贡献框）。"""
    data = json.loads(coco_json.read_text(encoding="utf-8"))
    imgs = {im["id"]: im for im in data.get("images", [])}
    per_img: dict[int, list[str]] = {}

    for ann in data.get("annotations", []):
        if ann.get("iscrowd"):
            continue
        im = imgs.get(ann.get("image_id"))
        if not im:
            continue
        w, h = float(im["width"]), float(im["height"])
        boxes = []
        for poly in coco_polygons(ann.get("segmentation")):
            xs, ys = poly[0::2], poly[1::2]
            boxes.append((min(xs), min(ys), max(xs), max(ys)))
        if not boxes and ann.get("bbox"):
            x, y, bw, bh = ann["bbox"]
            boxes.append((x, y, x + bw, y + bh))
        for x1, y1, x2, y2 in boxes:
            cx, cy = (x1 + x2) / 2 / w, (y1 + y2) / 2 / h
            bw, bh = (x2 - x1) / w, (y2 - y1) / h
            per_img.setdefault(im["id"], []).append(
                f"{CLS_ID[class_to]} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}"
            )
            stats[class_to] = stats.get(class_to, 0) + 1

    for iid, lines in per_img.items():
        im = imgs[iid]
        src = src_root / im["file_name"]
        if not src.exists():
            continue
        name = f"cs_{coco_json.parent.name}_{Path(im['file_name']).name}"
        if (dst_lbl / (Path(name).stem + ".txt")).exists():
            continue
        shutil.copy2(src, dst_img / name)
        (dst_lbl / (Path(name).stem + ".txt")).write_text("\n".join(lines) + "\n", encoding="utf-8")


def split_val(root: Path, val_ratio: float, seed: int = 42) -> tuple[int, int]:
    """把 images/train 里的一部分移到 images/val（按文件对）。"""
    idir, vdir = root / "images" / "train", ensure(root / "images" / "val")
    ldir, vlbl = root / "labels" / "train", ensure(root / "labels" / "val")
    files = sorted(f for f in idir.iterdir() if f.suffix.lower() in (".jpg", ".png", ".jpeg", ".bmp"))
    random.Random(seed).shuffle(files)
    n_val = int(len(files) * val_ratio)
    for f in files[:n_val]:
        shutil.move(str(f), str(vdir / f.name))
        lp = ldir / (f.stem + ".txt")
        if lp.exists():
            shutil.move(str(lp), str(vlbl / lp.name))
    return len(list(idir.iterdir())), len(list(vdir.iterdir()))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="datasets/delivery")
    ap.add_argument("--road-crack", default="datasets/road_crack")
    ap.add_argument("--pothole", default="datasets/_raw/hf/keremberke_pothole_seg")
    ap.add_argument("--crack-inst", default="datasets/_raw/hf/fcakyon_crack_inst_seg")
    ap.add_argument("--rdd", default="datasets/_raw/rdd_sample")
    ap.add_argument("--val-ratio", type=float, default=0.15)
    ap.add_argument(
        "--skip-crack-inst",
        action="store_true",
        help="不纳入 crack-instance-segmentation：该来源含大量混凝土墙面/石材裂缝，与路面域有偏移",
    )
    args = ap.parse_args()

    out = Path(args.out).resolve()
    if out.exists():
        shutil.rmtree(out)

    # ── A. 分割数据集 ──
    seg = out / "seg_4cls"
    seg_img, seg_lbl = ensure(seg / "images" / "train"), ensure(seg / "labels" / "train")
    stats_seg: dict[str, int] = {}

    rc = Path(args.road_crack)
    if rc.exists():
        add_yolo_seg(rc, {0: "D00", 1: "D20"}, seg_img, seg_lbl, stats_seg, "rc")
        print(f"road_crack 导入完成: {stats_seg}")

    pot = Path(args.pothole)
    if pot.exists():
        for sub in ("train", "valid", "test"):
            cj = pot / sub / "_annotations.coco.json"
            if cj.exists():
                add_coco(pot / sub, cj, "D40", seg_img, seg_lbl, stats_seg)
        print(f"pothole 导入完成: {stats_seg}")

    ci = Path(args.crack_inst)
    if ci.exists() and not args.skip_crack_inst:
        for sub in ("train", "valid", "test"):
            cj = ci / sub / "_annotations.coco.json"
            if cj.exists():
                add_coco(ci / sub, cj, "D00", seg_img, seg_lbl, stats_seg)
        print(f"crack_instance 导入完成: {stats_seg}")

    if seg_img.exists() and any(seg_img.iterdir()):
        tr, va = split_val(seg, args.val_ratio)
        write_yaml(seg, "seg")
        print(f"seg_4cls: train {tr} / val {va}, 实例 {stats_seg}")

    # ── B. 检测数据集 ──
    det = out / "det_4cls"
    det_img, det_lbl = ensure(det / "images" / "train"), ensure(det / "labels" / "train")
    stats_det: dict[str, int] = {}
    rdd = Path(args.rdd)
    if rdd.exists():
        # ashmeera 版 6 类：0 Block crack, 1 D00, 2 D10, 3 D20, 4 D40, 5 Repair
        add_yolo_det(rdd, {1: "D00", 2: "D10", 3: "D20", 4: "D40"}, det_img, det_lbl, stats_det, "rdd")
        print(f"RDD2022 导入完成: {stats_det}")

    # 掩膜数据也压成框补进检测集：D40 在 RDD 子集里极少，这里能补上百个实例
    if pot.exists():
        for sub in ("train", "valid", "test"):
            cj = pot / sub / "_annotations.coco.json"
            if cj.exists():
                add_coco_as_det(pot / sub, cj, "D40", det_img, det_lbl, stats_det)
        print(f"坑槽掩膜转框后: {stats_det}")

    if det_img.exists() and any(det_img.iterdir()):
        tr, va = split_val(det, args.val_ratio)
        write_yaml(det, "det")
        print(f"det_4cls: train {tr} / val {va}, 实例 {stats_det}")

    # ── C. 清单 ──
    manifest = {
        "classes": CLASSES,
        "class_names": IMPORT_NAMES,
        "seg_4cls": {"instances": stats_seg},
        "det_4cls": {"instances": stats_det},
        "sources": {
            "road_crack": "Kaggle rukiyeaydn/road-crack-dataset（正射影像 + 类别索引掩膜，已转换）",
            "pothole": "HuggingFace keremberke/pothole-segmentation（COCO 多边形）",
            "crack_inst": "HuggingFace fcakyon/crack-instance-segmentation（COCO 多边形）",
            "rdd2022": "HuggingFace ashmeera/rdd2022-yolo（RDD2022 China_Drone 子集，YOLO 框）",
        },
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n" + json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
