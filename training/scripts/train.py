#!/usr/bin/env python3
"""
路面病害分割模型训练脚本（CPU 友好）

设计要点：
  - 复用项目已有的 server/models/best.pt 作为预训练初始化（YOLO26s-seg），
    避免依赖被墙的 GitHub 权重下载；
  - cache='ram' 把数据集缓存进内存（32G 内存够用），显著减少 CPU 训练 IO 开销；
  - 支持冻结主干（--freeze）做快速收敛的头部微调；
  - 训练过程与结果全部落盘到 runs/ 下，便于写报告。

用法：
  python train.py --data ../road_crack/data.yaml --epochs 30 --imgsz 640
  python train.py --data ... --weights ../../server/models/best.pt --freeze 10 --epochs 20
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parent.parent / ".ultralytics"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="", help="data.yaml 路径（--resume 时可省略）")
    ap.add_argument("--weights", default="", help="初始化权重 .pt；留空则从 yaml 结构训练")
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--batch", type=int, default=8)
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--freeze", type=int, default=0, help="冻结前 N 层")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--name", default="road_crack_seg")
    ap.add_argument("--patience", type=int, default=10)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument(
        "--resume",
        action="store_true",
        help="断点续训：--weights 指向该次训练的 last.pt，沿用原始超参跑完剩余轮次",
    )
    args = ap.parse_args()

    from ultralytics import YOLO

    data_path = Path(args.data).resolve() if args.data else None
    if not args.resume and (data_path is None or not data_path.exists()):
        print(f"[x] data.yaml 不存在: {data_path}", flush=True)
        return 1

    if args.resume:
        # 断点续训：last.pt 里存了原始 train_args 与优化器状态，
        # resume=True 会自动接着上次的轮次编号跑完 epochs 总轮数。
        if not args.weights:
            print("[x] --resume 需要 --weights 指向该次训练的 last.pt", flush=True)
            return 1
        ckpt = Path(args.weights).resolve()
        if not ckpt.exists():
            print(f"[x] 断点文件不存在: {ckpt}", flush=True)
            return 1
        print(f"[i] 断点续训: {ckpt}", flush=True)
        model = YOLO(str(ckpt))

        t0 = time.time()
        results = model.train(resume=True, device=args.device)
        elapsed = time.time() - t0

        save_dir = Path(results.save_dir) if hasattr(results, "save_dir") else ckpt.parent.parent
        _write_summary(save_dir, args, elapsed, init=f"resume:{ckpt}")
        return 0

    if args.weights:
        w = Path(args.weights).resolve()
        print(f"[i] 从权重初始化: {w}", flush=True)
        model = YOLO(str(w))
    else:
        print("[i] 未指定权重，尝试使用 yolo26n-seg 结构从零训练", flush=True)
        model = YOLO("yolo26n-seg.yaml")

    t0 = time.time()
    results = model.train(
        data=str(data_path),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        workers=args.workers,
        device=args.device,
        freeze=args.freeze or None,
        patience=args.patience,
        seed=args.seed,
        cache="ram",
        project=str(Path(__file__).resolve().parent.parent / "runs"),
        name=args.name,
        exist_ok=True,
        plots=True,
        val=True,
        verbose=True,
        amp=False,
    )
    elapsed = time.time() - t0

    save_dir = Path(results.save_dir) if hasattr(results, "save_dir") else Path("runs") / args.name
    _write_summary(save_dir, args, elapsed, init=args.weights or "scratch")
    return 0


def _write_summary(save_dir: Path, args, elapsed: float, init: str) -> dict:
    """把本次训练的配置 + results.csv 末行指标落盘为 train_summary.json。"""
    best = save_dir / "weights" / "best.pt"

    summary = {
        "epochs": args.epochs,
        "imgsz": args.imgsz,
        "batch": args.batch,
        "freeze": args.freeze,
        "init_weights": init,
        "elapsed_seconds": round(elapsed, 1),
        "elapsed_human": f"{elapsed / 3600:.2f} h",
        "save_dir": str(save_dir),
        "best_weights": str(best) if best.exists() else None,
    }

    res_file = save_dir / "results.csv"
    if res_file.exists():
        rows = [r for r in res_file.read_text().strip().splitlines() if r.strip()]
        if len(rows) >= 2:
            head = [h.strip() for h in rows[0].split(",")]
            last = [v.strip() for v in rows[-1].split(",")]
            kv = dict(zip(head, last))
            summary["final_metrics"] = {
                k: kv.get(k) for k in kv
                if any(s in k.lower() for s in ("map", "fitness", "precision", "recall", "loss", "iou"))
            }

    out = save_dir / "train_summary.json"
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n[✓] 训练完成")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return summary


if __name__ == "__main__":
    sys.exit(main())
