# 训练流水线

本目录保存「AI 路面病害系统」分割模型的**可复现训练资产**：数据构建/均衡脚本、训练与评估脚本、两阶段训练参数与逐轮指标。完整文字说明见根目录 [`../训练过程说明.md`](../训练过程说明.md)，这里只列怎么用。

## 目录

```
training/
├── README.md
├── scripts/
│   ├── fetch_hf_dataset.py       从 HuggingFace 拉取原始数据集
│   ├── sample_rdd2022.py         RDD2022 采样与类别整理
│   ├── convert_dataset.py        索引掩膜 / COCO 等格式 → YOLO-seg
│   ├── build_delivery.py         从公开源构建 seg_4cls / det_4cls
│   ├── balance_classes.py        每图保留 1 个 D00 实例，生成类别均衡集
│   ├── build_release.py          打包数据集交付 zip（README / 预览图 / 权重）
│   ├── train.py                  训练入口（CPU 友好，含续训处理）
│   ├── eval_per_class.py         按类别输出 AP50 / AP50-95 / P / R
│   ├── plot_training_curve.py    两阶段训练曲线图
│   ├── verify.py                 训练后推理 + 指标 + 可视化
│   ├── compare_box_vs_mask.py    框 / 掩膜口径对比
│   ├── compare_weights_street.py 两版权重在街景实拍上的对照
│   ├── verify_cone_fix.py        锥桶底座抑制前后对比图
│   ├── render_export_preview.py  导出标注图渲染校验
│   ├── viz_balance_review.py     均衡前后标注对比可视化
│   └── build_nearfield.py / append_crack_valid.py / fix_dataset_path.py
├── runs/
│   ├── mobile_seg_D00_D40/       阶段 1：args.yaml、results.csv
│   └── mobile_seg_bal/           阶段 2：args.yaml、results.csv、results.png
├── artifacts/                    历史权重备份（.gitignore，不入库）
└── viz/                          数据质检与对照图（.gitignore，不入库）
```

> 权重不入库，线上唯一权重是 `server/models/best.pt`。训练产物仅保留参数与指标（体积很小），便于对照复现。

## 环境

```bash
python -m venv .venv
# 任选可用 Pypi 源（本机实测华为云镜像可用）
.venv/Scripts/python.exe -m pip install --index-url https://repo.huaweicloud.com/repository/pypi/simple ultralytics
```

CPU 训练耗时参考（16 线程 Intel Core Ultra 7 155H，无独显）：`imgsz=640 / batch=8` 约 13~18 分钟/轮，两阶段共 26 轮约 6 小时。

## 数据怎么来

数据集本体约 1.4 GB，不入库。两种方式：

1. **要交付包**：`road_damage_dataset_2026-12-13.zip`（229 MB）由 `build_release.py` 生成，含 `data/seg_4cls`、`data/det_4cls`、`data/seg_d00_d40`、三张预览图、`tools/` 与 `model/best.pt`。
2. **自己重建**（需要能访问 HuggingFace / Kaggle）：

```bash
# 1) 拉取公开原始数据（road-crack / pothole-seg / rdd2022-yolo 等）
python training/scripts/fetch_hf_dataset.py --help

# 2) 构建 4 类数据集（seg_4cls 806/140 张；det_4cls 281/49 张）
python training/scripts/build_delivery.py --out datasets/delivery

# 3) 生成 2 类训练集与类别均衡版（阶段 2 用）
python training/scripts/balance_classes.py
```

原始来源与类别映射（D00/D10/D20/D40 沿用 RDD2022 四级编码）见 `../训练过程说明.md` 第 2 节。

**索引掩膜 → 类别映射**（Kaggle `rukiyeaydn/road-crack-dataset`，经可视化核对）：

| 掩膜值 | 含义 | 映射到本项目类别 |
|---|---|---|
| 0 | 背景 | — |
| 1 | 网状 / 龟裂型裂缝（不规则连片） | D20 龟裂 |
| 2 | 长条线性裂缝 | D00 纵向裂缝 |
| 3 | 板间接缝（非病害） | 丢弃 |

## 两阶段训练

| | 阶段 1 | 阶段 2 |
| --- | --- | --- |
| 数据 | `mobile_seg`（D00 1019 / D40 207） | `mobile_seg_bal`（D00 281 / D40 207） |
| 起点 | 预训练 YOLO26s-seg | 阶段 1 的 `best.pt` |
| epochs | 16（14 轮早停） | 12 |
| 优化器 | AdamW，lr0=1.667e-3，lrf=0.01 | auto，lr0=0.01，warmup 3 |
| batch / imgsz | 8 / 640 | 8 / 640 |
| 最佳轮 | ep14：mask mAP50 **0.6825** | ep11：mask mAP50 **0.6232**（坑槽单类 **0.9729**） |
| 参数与指标 | `runs/mobile_seg_D00_D40/` | `runs/mobile_seg_bal/` |

复现命令（CPU，无 GPU）：

```bash
# 阶段 1
yolo segment train model=yolo11s-seg.pt data=<seg>/data.yaml \
  epochs=16 batch=8 imgsz=640 device=cpu optimizer=AdamW lr0=0.001667 \
  close_mosaic=10 seed=42 deterministic=True cache=ram

# 阶段 2（在均衡集上微调）
yolo segment train model=<阶段1 best.pt> data=<seg_bal>/data.yaml \
  epochs=12 batch=8 imgsz=640 device=cpu workers=2 lr0=0.01 lrf=0.01 \
  warmup_epochs=3 close_mosaic=10 seed=42 cache=ram

# 评估（按类）与曲线
python training/scripts/eval_per_class.py
python training/scripts/plot_training_curve.py
```

> 踩坑提醒：`--resume` 会恢复 checkpoint 里保存的 `train_args`，命令行新给的 `epochs/lr0` 会被忽略；改参数请新起 run。

## 已知局限

- 训练集**没有负样本**（每张图至少有一个病害），模型对干净路面会多余检出；`seg_4cls` 中 D10 掩膜实例为 0。
- `seg_4cls` 多来自近景 / 正射，实拍街景存在域偏移，靠阶段 2 的实拍数据与类别均衡部分缓解。
- CPU 训练，`imgsz` 与轮数受限；换 GPU 后可直接放大 `epochs / imgsz / batch` 与模型规模。

详见 [`../训练过程说明.md`](../训练过程说明.md) 第 6 节。
