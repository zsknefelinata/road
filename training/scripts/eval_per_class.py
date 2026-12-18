"""按类别拆分的评估：同一验证集上对比两个权重的 D00 / D40 表现。

用法：
  python training/scripts/eval_per_class.py \
      --data datasets/mobile_seg_bal/data.yaml \
      --weights a.pt b.pt --tag "ep14" "balanced"
"""
from __future__ import annotations

import argparse
import json
import os
import sys

os.environ.setdefault("YOLO_CONFIG_DIR", os.path.abspath(".ultralytics"))


def evaluate(weights: str, data: str, imgsz: int, device: str) -> dict:
    from ultralytics import YOLO

    model = YOLO(weights)
    r = model.val(data=data, imgsz=imgsz, device=device, verbose=False, plots=False)
    names = r.names

    def per_class(metric, key_ap50: str, key_ap: str):
        out = {}
        idx = list(metric.ap_class_index) if hasattr(metric, "ap_class_index") else []
        for i, cid in enumerate(idx):
            name = names[int(cid)] if isinstance(names, dict) else str(cid)
            out[name] = {
                "AP50": round(float(metric.ap50[i]), 4),
                "AP50-95": round(float(metric.ap[i]), 4),
                "P": round(float(metric.p[i]), 4),
                "R": round(float(metric.r[i]), 4),
            }
        return out

    return {
        "weights": weights,
        "box": per_class(r.box, "mAP50", "mAP50-95"),
        "mask": per_class(r.seg, "mAP50", "mAP50-95"),
        "box_all": round(float(r.box.map50), 4),
        "mask_all": round(float(r.seg.map50), 4),
        "mask_all_50_95": round(float(r.seg.map), 4),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--weights", nargs="+", required=True)
    ap.add_argument("--tag", nargs="+", default=None)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--out", default="training/viz/per_class_eval.json")
    args = ap.parse_args()

    tags = args.tag or [str(i) for i in range(len(args.weights))]
    results = []
    for tag, w in zip(tags, args.weights):
        print(f"[..] 评估 {tag}: {w}", flush=True)
        res = evaluate(w, args.data, args.imgsz, args.device)
        res["tag"] = tag
        results.append(res)
        print(json.dumps({"tag": tag, "box": res["box"], "mask": res["mask"]}, ensure_ascii=False, indent=2), flush=True)

    # 对比表
    print("\n=== 按类别对比（掩膜指标 mask）===", flush=True)
    classes = sorted({c for r in results for c in r["mask"]})
    header = f"{'类别':<8}" + "".join(f"{r['tag'] + ' AP50':>16}{r['tag'] + ' AP50-95':>20}" for r in results)
    print(header)
    for c in classes:
        line = f"{c:<8}"
        for r in results:
            m = r["mask"].get(c, {})
            line += f"{m.get('AP50', 0):>16.4f}{m.get('AP50-95', 0):>20.4f}"
        print(line)
    line = f"{'汇总':<8}"
    for r in results:
        line += f"{r['mask_all']:>16.4f}{r['mask_all_50_95']:>20.4f}"
    print(line)

    json.dump(results, open(args.out, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\n[✓] 明细已写入 {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
