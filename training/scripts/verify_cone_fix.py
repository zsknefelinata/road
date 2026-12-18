#!/usr/bin/env python3
"""验证「锥桶底座抑制」上线前后的差别。

同一张图跑两次推理（关掉 / 打开 suppress_cone_bases），把结果转成前端识别 JSON 格式，
再用 render_export_preview.py 的同一套绘制规格出图，最后拼一张左右对比图。

用法:
  python training/scripts/verify_cone_fix.py --image server/uploads/xxx.jpg
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "server"))

import inference  # noqa: E402


def to_recog(result: dict) -> dict:
    """把 inference.py 的输出转成前端识别结果的结构（坐标归一化 0..1）。"""
    page = result["results"][0]
    w, h = page["width"], page["height"]
    detections = []
    for det in page["detections"]:
        polys = det.get("polygons") or []
        norm = []
        for comp in polys:
            outer = [{"x": round(p[0] / w, 4), "y": round(p[1] / h, 4)} for p in comp["outer"]]
            holes = [
                [{"x": round(p[0] / w, 4), "y": round(p[1] / h, 4)} for p in hole]
                for hole in comp.get("holes") or []
            ]
            norm.append({"outer": outer, "holes": holes})
        detections.append({
            "id": det["classCode"],
            "type": det["className"],
            "label": det["label"],
            "confidence": det["confidence"],
            "pixelArea": det["pixelArea"],
            "bbox": [round(v, 1) for v in det["bbox"]],
            "polygon": [{"x": round(p[0] / w, 4), "y": round(p[1] / h, 4)} for p in det["polygon"]],
            "polygons": norm,
        })
    return {"data": {"width": w, "height": h, "detections": detections}}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--out", default="training/viz/user2/cone_fix_compare.jpg")
    ap.add_argument("--zoom", default="", help="对比图裁剪区域 x1,y1,x2,y2")
    args = ap.parse_args()

    image = Path(args.image)
    out = ROOT / args.out
    tmp = out.parent
    tmp.mkdir(parents=True, exist_ok=True)

    # ① 关掉抑制
    original_fn = inference.suppress_cone_bases
    inference.suppress_cone_bases = lambda binary, rects: (binary, False)  # type: ignore[assignment]
    before = inference.run_inference(str(ROOT / "server/models/best.pt"), str(image))
    inference.suppress_cone_bases = original_fn  # type: ignore[assignment]

    # ② 打开抑制
    after = inference.run_inference(str(ROOT / "server/models/best.pt"), str(image))

    for tag, res in (("before", before), ("after", after)):
        recog_path = tmp / f"cone_{tag}.json"
        recog_path.write_text(json.dumps(to_recog(res), ensure_ascii=False), encoding="utf-8")
        subprocess.run(
            [sys.executable, str(ROOT / "training/scripts/render_export_preview.py"),
             "--image", str(image), "--recog", str(recog_path),
             "--out", str(tmp / f"cone_{tag}.png")],
            check=True,
        )
        page = res["results"][0]
        for det in page["detections"]:
            print(f"[{tag}] {det['classCode']} conf={det['confidence']:.3f} "
                  f"bbox={[round(v) for v in det['bbox']]} px={det['pixelArea']}")

    a = cv2.imread(str(tmp / "cone_before.png"))
    b = cv2.imread(str(tmp / "cone_after.png"))
    if a is None or b is None:
        raise SystemExit("渲染失败")

    if args.zoom:
        x1, y1, x2, y2 = (int(v) for v in args.zoom.split(","))
        a, b = a[y1:y2, x1:x2], b[y1:y2, x1:x2]

    gap = 16
    canvas = cv2.copyMakeBorder(a, 0, 0, 0, gap, cv2.BORDER_CONSTANT, value=(30, 30, 30))
    canvas = cv2.hconcat([canvas, b])
    for text, x in (("BEFORE", 12), ("AFTER", a.shape[1] + gap + 12)):
        cv2.putText(canvas, text, (x, 34), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2, cv2.LINE_AA)
    cv2.imwrite(str(out), canvas)
    print(f"[ok] {out}")


if __name__ == "__main__":
    main()
