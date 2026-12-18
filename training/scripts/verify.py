#!/usr/bin/env python3
"""
训练结果验证：在验证集上跑一次独立评估，并输出指标、混淆矩阵与预测可视化。

用法：
  python verify.py --weights runs/xxx/weights/best.pt --data ../../datasets/road_crack/data.yaml
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parent.parent / ".ultralytics"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--imgsz", type=int, default=512)
    # mAP 应按全置信度区间积分；conf>0.001 会截断低分预测、系统性低估 mAP
    ap.add_argument("--conf", type=float, default=0.001)
    ap.add_argument("--split", default="val")
    ap.add_argument("--out", default="", help="输出目录，默认与权重同级的 eval/")
    args = ap.parse_args()

    from ultralytics import YOLO

    w = Path(args.weights).resolve()
    out = Path(args.out).resolve() if args.out else w.parent.parent / "eval"
    out.mkdir(parents=True, exist_ok=True)

    model = YOLO(str(w))
    metrics = model.val(
        data=str(Path(args.data).resolve()),
        imgsz=args.imgsz,
        conf=args.conf,
        device="cpu",
        split=args.split,
        project=str(out.parent),
        name=out.name,
        exist_ok=True,
        plots=True,
        verbose=True,
    )

    summary = {
        "weights": str(w),
        "imgsz": args.imgsz,
        "conf": args.conf,
        "classes": model.names,
        "box": {
            "mAP50": round(float(getattr(metrics.box, "map50", 0)), 4),
            "mAP50-95": round(float(getattr(metrics.box, "map", 0)), 4),
            "precision": round(float(getattr(metrics.box, "mp", 0)), 4),
            "recall": round(float(getattr(metrics.box, "mr", 0)), 4),
        },
        "seg": {
            "mAP50": round(float(getattr(metrics.seg, "map50", 0)), 4),
            "mAP50-95": round(float(getattr(metrics.seg, "map", 0)), 4),
            "precision": round(float(getattr(metrics.seg, "mp", 0)), 4),
            "recall": round(float(getattr(metrics.seg, "mr", 0)), 4),
        },
        "per_class": {},
    }

    names = model.names
    try:
        idx = list(metrics.box.ap_class_index)
        for i, c in enumerate(idx):
            m50 = float(metrics.box.ap50[i])
            m = float(metrics.box.ap[i])
            pm50 = float(metrics.seg.ap50[i]) if hasattr(metrics.seg, "ap50") else None
            summary["per_class"][names[int(c)]] = {
                "box_mAP50": round(m50, 4),
                "box_mAP50-95": round(m, 4),
                "seg_mAP50": round(pm50, 4) if pm50 is not None else None,
            }
    except Exception as e:  # noqa: BLE001
        summary["per_class_error"] = str(e)

    (out / "eval_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
