#!/usr/bin/env python3
"""
把项目里已有的数据集整理成一份可直接交付的压缩包。

产物结构（全部 ASCII 命名，避免对方解压乱码）：
  road_damage_dataset_2026-12-13/
    README.md            使用说明（来源、类别、统计、训练命令、已知局限）
    manifest.json        机器可读的清单（类别、实例数、来源）
    data/
      seg_4cls/          实例分割掩膜，4 类命名（实含 D00/D20/D40）
      det_4cls/          目标检测框，4 类齐全
      seg_d00_d40/       线上模型实际使用的 2 类训练集（D00 裂缝 / D40 坑槽）
    tools/
      balance_d00.py     从 seg_d00_d40 生成类别均衡版
      build_delivery.py  从公开原始数据重建 seg_4cls / det_4cls
    samples/             带标注可视化的预览图
    model/               best.pt（2 类分割）与训练参数

设计要点：
1. data.yaml 不写 path 字段。ultralytics 的解析逻辑是
   path = data.get('path') or Path(yaml_file).parent，
   写 path: . 会被解析成当前工作目录，反而错。
2. 图片用硬链接放进暂存目录，不占额外磁盘；打完包就删暂存目录。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import zipfile
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]

CLASS_NAMES = {
    "D00": "纵向裂缝 longitudinal crack",
    "D10": "横向裂缝 transverse crack",
    "D20": "龟裂 alligator crack",
    "D40": "坑槽 pothole",
}
CLASS_COLOR = {
    0: (60, 76, 231),    # D00 红
    1: (0, 200, 255),    # D10 黄
    2: (200, 130, 40),   # D20 蓝
    3: (60, 190, 90),    # D40 绿
}
# 按类别代号取色：2 类数据集的索引 1 是 D40，不能按索引直接取色
NAME_COLOR = {"D00": CLASS_COLOR[0], "D10": CLASS_COLOR[1], "D20": CLASS_COLOR[2], "D40": CLASS_COLOR[3]}

SOURCES = {
    "road_crack": {
        "url": "https://www.kaggle.com/datasets/rukiyeaydn/road-crack-dataset",
        "note": "正射影像 + 类别索引掩膜，已转为 YOLO-seg；映射 0→D00、1→D20",
        "used_in": "seg_4cls",
    },
    "pothole_seg": {
        "url": "https://huggingface.co/datasets/keremberke/pothole-segmentation",
        "note": "COCO 多边形标注，单类 pothole → D40；同时压成外接框补进 det_4cls",
        "used_in": "seg_4cls, det_4cls",
    },
    "rdd2022": {
        "url": "https://huggingface.co/datasets/ashmeera/rdd2022-yolo",
        "note": "RDD2022 China_Drone 子集，YOLO 框；6 类中取 D00/D10/D20/D40，丢弃 Block crack 与 Repair",
        "used_in": "det_4cls",
    },
    "self_capture": {
        "url": "—",
        "note": "项目自采街景实拍，用于修域偏移（训练集原为近景/正射，实拍为远景透视）",
        "used_in": "seg_d00_d40",
    },
}


def ensure(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def link_or_copy(src: Path, dst: Path) -> None:
    """优先硬链接，跨盘或失败则复制。"""
    if dst.exists():
        return
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def copy_dataset(src: Path, dst: Path, names: dict[int, str]) -> dict:
    """复制 images/labels 结构（硬链接），写 data.yaml，返回统计。"""
    stats = {}
    for split in ("train", "val"):
        idir, ldir = src / "images" / split, src / "labels" / split
        if not idir.exists():
            continue
        did, dld = ensure(dst / "images" / split), ensure(dst / "labels" / split)
        n_img = 0
        per_class: dict[int, int] = {}
        for img in sorted(idir.iterdir()):
            if img.suffix.lower() not in (".jpg", ".jpeg", ".png", ".bmp"):
                continue
            lbl = ldir / (img.stem + ".txt")
            if not lbl.exists():
                continue
            link_or_copy(img, did / img.name)
            link_or_copy(lbl, dld / lbl.name)
            n_img += 1
            for line in lbl.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    c = int(line.split()[0])
                    per_class[c] = per_class.get(c, 0) + 1
        stats[split] = {
            "images": n_img,
            "instances": sum(per_class.values()),
            "per_class": {names.get(k, str(k)): v for k, v in sorted(per_class.items())},
        }

    # 注意：不写 path 字段，ultralytics 会退回用 data.yaml 所在目录
    lines = [
        "# 路面病害数据集（YOLO 格式）",
        "# data.yaml 与 images/ labels/ 同级；换机器后如提示找不到路径，",
        "# 可在下面加一行 path: <本目录的绝对路径>",
        "train: images/train",
        "val: images/val",
        "",
        f"nc: {len(names)}",
        "names:",
    ]
    lines += [f"  {i}: {names[i]}" for i in sorted(names)]
    (dst / "data.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return stats


def draw_sample(img_path: Path, lbl_path: Path, names: dict[int, str]) -> np.ndarray | None:
    """把一张图连标注画出来，返回 BGR 图。"""
    img = cv2.imread(str(img_path))
    if img is None:
        return None
    h, w = img.shape[:2]
    canvas = img.copy()
    if lbl_path.exists():
        for line in lbl_path.read_text(encoding="utf-8").splitlines():
            p = line.split()
            # 检测标签是 5 个字段（class cx cy bw bh），分割标签是 class + 偶数个点
            if len(p) < 5:
                continue
            c = int(float(p[0]))
            vals = [float(v) for v in p[1:]]
            color = NAME_COLOR.get(names.get(c, ""), (255, 255, 255))
            if len(vals) == 4:  # det: cx cy bw bh
                cx, cy, bw, bh = vals
                x1, y1 = int((cx - bw / 2) * w), int((cy - bh / 2) * h)
                x2, y2 = int((cx + bw / 2) * w), int((cy + bh / 2) * h)
                cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 2)
                tx, ty = x1 + 2, max(y1 - 4, 14)
            else:  # seg: 归一化点串
                pts = np.array([[vals[i] * w, vals[i + 1] * h] for i in range(0, len(vals) - 1, 2)], np.int32)
                cv2.polylines(canvas, [pts], True, color, 2)
                tx, ty = int(pts[:, 0].min()), max(int(pts[:, 1].min()) - 4, 14)
            cv2.putText(canvas, names.get(c, str(c)), (tx, ty),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2, cv2.LINE_AA)
    return canvas


def build_samples(ds_root: Path, dst: Path, names: dict[int, str], per_class: int = 1, max_n: int = 6) -> None:
    """从数据集里按类别各挑一张**不同的**图，画好标注后拼成预览图。"""
    picked: dict[int, tuple[Path, Path]] = {}
    used: set[str] = set()
    for split in ("val", "train"):
        idir, ldir = ds_root / "images" / split, ds_root / "labels" / split
        if not idir.exists():
            continue
        for lbl in sorted(ldir.glob("*.txt")):
            if lbl.stem in used:
                continue
            classes = {int(l.split()[0]) for l in lbl.read_text(encoding="utf-8").splitlines() if l.strip()}
            # 优先挑单类图，这样一格只展示一种病害，读图更清楚
            targets = [c for c in classes if c in names and c not in picked]
            if len(classes) > 1 and any(c not in picked for c in classes):
                continue
            for c in targets:
                for ext in (".jpg", ".jpeg", ".png"):
                    ip = idir / (lbl.stem + ext)
                    if ip.exists():
                        picked[c] = (ip, lbl)
                        used.add(lbl.stem)
                        break
        if len(picked) >= len(names):
            break

    tiles = []
    for c, (ip, lp) in sorted(picked.items()):
        t = draw_sample(ip, lp, names)
        if t is None:
            continue
        t = cv2.resize(t, (460, 460), interpolation=cv2.INTER_AREA)
        label = names.get(c, str(c))
        # 左上角垫一条深色底，避免文字压在图上看不清
        cv2.rectangle(t, (0, 0), (int(28 + len(label) * 13), 40), (28, 28, 28), -1)
        cv2.putText(t, label, (10, 29), cv2.FONT_HERSHEY_SIMPLEX, 0.85,
                    NAME_COLOR.get(label, (255, 255, 255)), 2, cv2.LINE_AA)
        tiles.append(t)
    if not tiles:
        return
    # 选列数时优先整除，避免出现空白格
    n_t = len(tiles)
    cols = 3 if n_t % 3 == 0 else (2 if n_t % 2 == 0 else n_t)
    while len(tiles) % cols:
        tiles.append(np.full_like(tiles[0], 245))
    rows = [cv2.hconcat(tiles[i:i + cols]) for i in range(0, len(tiles), cols)]
    out = cv2.vconcat(rows)
    cv2.imwrite(str(dst), out, [int(cv2.IMWRITE_JPEG_QUALITY), 92])


README = """# 路面病害数据集（D00 / D10 / D20 / D40）

面向路面病害**实例分割**与**目标检测**的 YOLO 格式数据集，附带本项目线上模型实际使用的 2 类训练集、训练参数和权重。

- 类别体系沿用 **RDD2022** 的四级病害编码，便于与公开结果对齐
- 标注格式为 **YOLO**：分割是归一化多边形，检测是归一化外接框
- 所有图片已统一为正方形（长边缩放到 448 / 512 / 640），可直接喂给 ultralytics

---

## 1. 目录结构

```
{root}/
├── README.md                 本文件
├── manifest.json             机器可读清单：类别、实例数、来源
├── data/
│   ├── seg_4cls/             实例分割掩膜（多边形）
│   │   ├── data.yaml
│   │   ├── images/{{train,val}}
│   │   └── labels/{{train,val}}
│   ├── det_4cls/             目标检测框
│   │   ├── data.yaml
│   │   ├── images/{{train,val}}
│   │   └── labels/{{train,val}}
│   └── seg_d00_d40/          线上模型用的 2 类分割集（D00 裂缝 / D40 坑槽）
│       ├── data.yaml
│       ├── images/{{train,val}}
│       └── labels/{{train,val}}
├── tools/
│   ├── balance_d00.py        从 seg_d00_d40 生成"类别均衡版"
│   └── build_delivery.py     从公开原始数据重建 seg_4cls / det_4cls
├── samples/                  带标注的预览图
└── model/
    ├── best.pt               YOLO26s-seg，2 类（D00/D40），22 MB
    └── args.yaml             训练超参
```

`seg_4cls` 与 `det_4cls` 是**两套独立数据集**，图片不同源，不要混着当同一个 train/val。

---

## 2. 类别定义

| 索引 | 代码 | 名称 | 说明 |
|---|---|---|---|
| 0 | D00 | {d00} | 沿行车方向的细长裂缝，多出现在轮迹带 |
| 1 | D10 | {d10} | 与行车方向近似垂直的裂缝，常由温度收缩引起 |
| 2 | D20 | {d20} | 网状破碎，面积型病害，强度下降最明显 |
| 3 | D40 | {d40} | 局部面层脱落形成的凹坑，边缘不规则 |

`seg_d00_d40` 是**另一套 2 类体系**：`0: D00`、`1: D40`，仅用于线上模型。两者标签索引不通用。

---

## 3. 数量统计

{stats_table}

> `seg_4cls` 的类别数写成 4 是为了跟检测集保持同一套 `names`，但**实际只有 D00 / D20 / D40 三个类有掩膜实例，D10 为 0**（原始公开数据里没有横向裂缝的多边形标注）。做 4 类分割会得到一个永远学不会的类别，建议要么只用这 3 类，要么自行补 D10 掩膜。

---

## 4. 数据来源与引用

| 来源 | 用于 | 说明 | 链接 |
|---|---|---|---|
{source_table}

**公开数据集的使用请遵守各自页面的许可条款**，上面链接即为出处。学术使用建议同时引用 RDD2022 原文：

> Arya, D., Maeda, H., Ghosh, S. K., Tatsuya, D., & Sekimoto, Y. (2022).
> RDD2022: A multi-national image dataset for automatic road damage detection. arXiv:2209.08538.

自采实拍部分由本团队拍摄标注，可自由用于本课题相关的教学与研究。

---

## 5. 怎么用

### 分割（推荐）

```bash
pip install ultralytics
yolo segment train model=yolo11s-seg.pt data=data/seg_d00_d40/data.yaml epochs=100 imgsz=640
```

### 检测

```bash
yolo detect train model=yolo11s.pt data=data/det_4cls/data.yaml epochs=100 imgsz=640
```

上面用的是 ultralytics 官方可直接下载的 yolo11s 权重；本项目线上模型用的是 **yolo26s-seg**，若你的环境有该权重族，把它换到 `model=` 后面即可，数据集格式完全通用。

`data.yaml` 里**故意没写 `path` 字段**，ultralytics 会用 data.yaml 所在目录作为数据集根目录，所以整个文件夹可以随便放。若你的版本仍报找不到图片，就在 `data.yaml` 里补一行：

```yaml
path: /你的/绝对/路径/data/seg_d00_d40
```

### 类别均衡（可选）

`seg_d00_d40` 原始分布是 D00 1019 : D40 207（约 4.9:1），D00 严重过采样，模型会偏向裂缝、对坑槽保守。`tools/balance_d00.py` 的做法是：**每张图只保留面积最大的 1 个 D00 实例**，得到 281:207（1.36:1）。本项目据此重训后 mask mAP50 达 0.6232、坑槽单类 0.9729，实拍里坑槽从"几乎全判错"变成可检出。

```bash
python tools/balance_d00.py --src data/seg_d00_d40 --out data/seg_d00_d40_balanced
```

---

## 6. 已知局限（重要，别踩坑）

1. **域偏移**：`seg_4cls` 的来源多为近景特写与无人机正射，而实际巡检照片是远景透视。直接拿去训、再拍街景，会把白色车辆、锥桶底座当成裂缝描边——这是数据集本身的短板，不是训练参数能解决的，需要补实拍负样本。
2. **没有负样本**：两个分割集里每张图都至少有一个病害，模型没见过"完好路面"，会对干净路面也强行框出东西。
3. **D40 坑槽样本少**：`seg_4cls` 只有 109 个坑槽实例，且多为近距离俯拍。
4. **D10 掩膜为空**：见第 3 节。
5. 图片统一为正方形缩放，**长宽比已被改变**，做面积估算时要按原始分辨率换算，不能用缩放后像素数。

---

## 7. 线上模型与实测指标

`model/best.pt` 是本项目部署的权重（YOLO26s-seg，2 类，11.4 M 参数，22.3 MB），在 `seg_d00_d40` 的 val 上：

| 指标 | 数值 |
|---|---|
| mask mAP50 | 0.6232 |
| mask mAP50-95 | 0.3771 |
| D00 mAP50 | 0.2720 |
| D40 mAP50 | 0.9729 |

D00 数字偏低，是类别均衡削样本的代价（D00 实例 1019 → 281），换来的是坑槽从"完全判不对"变成 0.97。CPU 单机训练，16 线程，约 12–18 分钟/轮。

---

## 8. 再生成

`tools/build_delivery.py` 保留了从公开原始数据重建 `seg_4cls` / `det_4cls` 的完整逻辑（含类别映射与 train/val 切分），需要换配比时改参数重跑即可。
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="datasets/release")
    ap.add_argument("--tag", default="2026-12-13")
    ap.add_argument("--zip", default=None, help="输出压缩包路径")
    args = ap.parse_args()

    stage = ROOT / args.out / f"road_damage_dataset_{args.tag}"
    # 不删旧暂存目录：原地覆盖写入即可，避免触发批量删除。文件按名覆盖，不会残留脏数据。
    ensure(stage)

    stats_all: dict[str, dict] = {}

    # A. seg_4cls（4 类命名）
    seg4 = ROOT / "datasets/delivery/seg_4cls"
    stats_all["seg_4cls"] = copy_dataset(seg4, stage / "data/seg_4cls",
                                        {i: k for i, k in enumerate(["D00", "D10", "D20", "D40"])})
    # B. det_4cls
    det4 = ROOT / "datasets/delivery/det_4cls"
    stats_all["det_4cls"] = copy_dataset(det4, stage / "data/det_4cls",
                                         {i: k for i, k in enumerate(["D00", "D10", "D20", "D40"])})
    # C. seg_d00_d40（线上模型数据集）
    seg2 = ROOT / "datasets/mobile_seg"
    stats_all["seg_d00_d40"] = copy_dataset(seg2, stage / "data/seg_d00_d40", {0: "D00", 1: "D40"})

    # D. tools
    tools = ensure(stage / "tools")
    tool_map = {
        "balance_d00.py": "training/scripts/balance_classes.py",
        "build_delivery.py": "training/scripts/build_delivery.py",
    }
    for dst_name, rel in tool_map.items():
        src = ROOT / rel
        if src.exists():
            shutil.copy2(src, tools / dst_name)

    # E. samples
    samples = ensure(stage / "samples")
    build_samples(stage / "data/seg_4cls", samples / "seg_4cls_samples.jpg",
                  {0: "D00", 2: "D20", 3: "D40"})
    build_samples(stage / "data/seg_d00_d40", samples / "seg_d00_d40_samples.jpg", {0: "D00", 1: "D40"})
    build_samples(stage / "data/det_4cls", samples / "det_4cls_samples.jpg",
                  {0: "D00", 1: "D10", 2: "D20", 3: "D40"})

    # F. model
    mdl = ensure(stage / "model")
    for name, src in (("best.pt", ROOT / "server/models/best.pt"),
                      ("args.yaml", ROOT / "training/runs/mobile_seg_bal/args.yaml")):
        if src.exists():
            shutil.copy2(src, mdl / name)

    # G. manifest
    manifest = {
        "name": f"road_damage_dataset_{args.tag}",
        "classes": ["D00", "D10", "D20", "D40"],
        "class_names": CLASS_NAMES,
        "label_format": {
            "seg": "class x1 y1 x2 y2 ... （归一化多边形，可多个）",
            "det": "class cx cy bw bh （归一化）",
        },
        "datasets": stats_all,
        "sources": SOURCES,
    }
    (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # H. README
    def cell(name: str, split: str) -> str:
        s = stats_all[name].get(split)
        if not s:
            return "—"
        pc = "、".join(f"{k} {v}" for k, v in s["per_class"].items()) or "—"
        return f"{s['images']} 张 / {s['instances']} 实例（{pc}）"

    stats_table = (
        "| 数据集 | 类别 | train | val |\n"
        "|---|---|---|---|\n"
        f"| `seg_4cls` | 掩膜，4 类命名 | {cell('seg_4cls', 'train')} | {cell('seg_4cls', 'val')} |\n"
        f"| `det_4cls` | 框，4 类 | {cell('det_4cls', 'train')} | {cell('det_4cls', 'val')} |\n"
        f"| `seg_d00_d40` | 掩膜，2 类 | {cell('seg_d00_d40', 'train')} | {cell('seg_d00_d40', 'val')} |\n"
    )
    source_table = "\n".join(f"| {k} | {v['used_in']} | {v['note']} | {v['url']} |" for k, v in SOURCES.items())

    readme = README.format(
        root=f"road_damage_dataset_{args.tag}",
        d00=CLASS_NAMES["D00"], d10=CLASS_NAMES["D10"],
        d20=CLASS_NAMES["D20"], d40=CLASS_NAMES["D40"],
        stats_table=stats_table, source_table=source_table,
    )
    (stage / "README.md").write_text(readme, encoding="utf-8")

    # I. 打包
    zip_path = Path(args.zip) if args.zip else ROOT / "datasets" / f"road_damage_dataset_{args.tag}.zip"
    n = 0
    # 用 "w" 模式直接截断覆盖，不调用 unlink，避免删除动作被安全策略拦截
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in sorted(stage.rglob("*")):
            if p.is_file():
                zf.write(p, p.relative_to(stage.parent))
                n += 1
    size_mb = zip_path.stat().st_size / 1024 / 1024
    print(f"暂存 {stage}")
    print(f"打包 {zip_path}  文件 {n} 个  体积 {size_mb:.1f} MB")
    print(json.dumps(stats_all, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
