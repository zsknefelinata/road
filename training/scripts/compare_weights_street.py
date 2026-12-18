"""把两版权重在同一张街景照片上的结果并排渲染成一张对比图。

依赖 render_export_preview.py 的渲染函数，输入是 server/inference.py 的原始输出 JSON。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
]
TYPE_MAP = {"D00": "longitudinal", "D10": "transverse", "D20": "alligator", "D40": "pothole"}


def load_font(size: int):
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
    return ImageFont.load_default()


def to_recog(raw: dict, out_path: Path) -> str:
    img = raw["results"][0]
    w, h = img["width"], img["height"]
    dets = []
    for d in img["detections"]:
        dets.append({
            "type": TYPE_MAP.get(d["classCode"], "longitudinal"),
            "confidence": d["confidence"],
            "pixelArea": d["pixelArea"],
            "polygon": [{"x": round(p[0] / w, 4), "y": round(p[1] / h, 4)} for p in d["polygon"]],
        })
    out_path.write_text(json.dumps({"data": {"detections": dets}}, ensure_ascii=False), encoding="utf-8")
    return f"{len(dets)} 处"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--a-json", required=True, help="旧权重 inference 输出")
    ap.add_argument("--b-json", required=True, help="新权重 inference 输出")
    ap.add_argument("--a-title", default="旧权重")
    ap.add_argument("--b-title", default="新权重")
    ap.add_argument("--out", default="training/viz/street_compare.png")
    args = ap.parse_args()

    tmp = Path("training/viz/_tmp")
    tmp.mkdir(parents=True, exist_ok=True)
    renders = []
    for tag, jp, title in (("a", args.a_json, args.a_title), ("b", args.b_json, args.b_title)):
        raw = json.loads(Path(jp).read_text(encoding="utf-8"))
        rj = tmp / f"{tag}_recog.json"
        n = to_recog(raw, rj)
        png = tmp / f"{tag}.png"
        subprocess.run(
            [sys.executable, "training/scripts/render_export_preview.py",
             "--image", args.image, "--recog", str(rj), "--out", str(png)],
            check=True, stdout=subprocess.DEVNULL,
        )
        renders.append((title, n, png))
        print(f"[✓] {title}: {n}")

    # 并排拼接
    imgs = [Image.open(p).convert("RGB") for _, _, p in renders]
    nw = 760
    scaled = []
    for im in imgs:
        s = nw / im.width
        scaled.append(im.resize((nw, int(im.height * s)), Image.Resampling.LANCZOS))
    ch = max(i.height for i in scaled)

    head, gap = 58, 14
    W = nw * 2 + gap * 3
    H = ch + head + gap * 2
    canvas = Image.new("RGB", (W, H), (12, 14, 18))
    dr = ImageDraw.Draw(canvas)
    font, sub = load_font(26), load_font(20)
    for i, ((title, n, _), im) in enumerate(zip(renders, scaled)):
        x = gap + i * (nw + gap)
        dr.text((x + 4, 10), title, font=font, fill=(255, 255, 255))
        dr.text((x + 4, 40), f"检出 {n}", font=sub, fill=(150, 200, 255))
        canvas.paste(im, (x, head))

    outp = Path(args.out)
    outp.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(outp)
    print(f"[✓] {outp}  {canvas.width}x{canvas.height}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
