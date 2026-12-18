#!/usr/bin/env python3
"""按前端「导出标注图」按钮的绘制规格，离线渲染一张预览图。

用途：前端 canvas 逻辑没法在命令行跑，这里用完全相同的参数
（填充 alpha 0.26、描边宽度、标签底框、底部信息条）复刻一遍，
用真实识别结果验证导出效果，同时作为交付样例。

文字改用 PIL + 系统中文字体绘制（OpenCV 的 putText 不支持中文，会画成问号）。
注意：浏览器 canvas 用的是系统字体，中文正常，不受此处影响。

规格来源：src/components/drawing/ImageWorkbench.vue -> downloadAnnotated()

用法:
  python training/scripts/render_export_preview.py \
      --image server/uploads/RD-xxx/yyy.jpg \
      --recog training/viz/_recog.json \
      --out training/viz/export_sample.png
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

# 与前端 DISEASE_COLORS / DISEASE_LABELS 保持一致（BGR 顺序写入 OpenCV）
TYPE_COLORS = {
    "transverse": (6, 119, 217),
    "longitudinal": (235, 99, 37),
    "alligator": (237, 61, 124),
    "pothole": (38, 38, 220),
}
TYPE_LABELS = {
    "transverse": "横向裂缝",
    "longitudinal": "纵向裂缝",
    "alligator": "龟裂",
    "pothole": "坑槽",
}

FILL_ALPHA = 0.26
LABEL_ALPHA = 0.88

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
]


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--recog", required=True, help="recognition/results 的 JSON")
    ap.add_argument("--out", default="training/viz/export_sample.png")
    ap.add_argument("--stamp", default="", help="底部信息条时间戳，留空则不显示时间")
    args = ap.parse_args()

    img = cv2.imread(args.image)
    if img is None:
        raise SystemExit(f"读不到图片: {args.image}")
    H, W = img.shape[:2]

    data = json.loads(Path(args.recog).read_text(encoding="utf-8"))["data"]
    dets = [d for d in data.get("detections", []) if d.get("polygon")]

    line_w = max(2, round(min(W, H) / 320))
    canvas = img.copy()
    labels: list[tuple[str, int, int, tuple[int, int, int]]] = []

    for det in dets:
        color = TYPE_COLORS.get(det["type"], (200, 200, 200))

        # 轮廓可能是「外轮廓 + 孔洞」多个环；孔洞必须挖空，否则环内完好路面会被涂实
        comps = det.get("polygons") or [{"outer": det["polygon"], "holes": []}]
        fill_mask = np.zeros((H, W), np.uint8)
        rings: list[np.ndarray] = []
        for comp in comps:
            outer = np.array([[int(p["x"] * W), int(p["y"] * H)] for p in comp["outer"]], dtype=np.int32)
            if len(outer) < 3:
                continue
            cv2.fillPoly(fill_mask, [outer], 255)
            for hole in comp.get("holes") or []:
                hpts = np.array([[int(p["x"] * W), int(p["y"] * H)] for p in hole], dtype=np.int32)
                if len(hpts) >= 3:
                    cv2.fillPoly(fill_mask, [hpts], 0)
                    rings.append(hpts)
            rings.append(outer)

        if not rings:
            continue

        overlay = canvas.copy()
        overlay[fill_mask > 0] = color
        canvas = cv2.addWeighted(overlay, FILL_ALPHA, canvas, 1 - FILL_ALPHA, 0)
        for ring in rings:
            cv2.polylines(canvas, [ring], True, color, line_w, cv2.LINE_AA)

        anchor = rings[-1]
        labels.append((TYPE_LABELS.get(det["type"], det["type"]), int(anchor[0][0]), int(anchor[0][1]), color))

    # ── 文字部分交给 PIL ──
    font_size = max(14, round(min(W, H) / 34))
    font = load_font(font_size)
    strip_h = max(44, round(H * 0.032))
    info_size = max(12, round(strip_h * 0.33))
    info_font = load_font(info_size)

    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB)
    composed = Image.new("RGB", (W, H + strip_h), (17, 24, 39))
    composed.paste(Image.fromarray(rgb), (0, 0))
    draw = ImageDraw.Draw(composed, "RGBA")

    for text, ax, ay, color in labels:
        tw = draw.textlength(text, font=font)
        lx = min(max(ax, 4), max(W - tw - 12, 4))
        ly = max(ay - font_size * 0.7, font_size + 4)
        draw.rectangle([lx - 5, ly - font_size, lx + tw + 5, ly + 7],
                       fill=(color[2], color[1], color[0], int(255 * LABEL_ALPHA)))
        draw.text((lx, ly - font_size + 2), text, font=font, fill=(255, 255, 255))

    stamp = f"｜{args.stamp}" if args.stamp else ""
    info = f"检出 {len(dets)} 处病害｜轮廓掩膜标注{stamp}"
    draw.text((int(strip_h * 0.4), H + strip_h / 2), info, font=info_font,
              fill=(243, 244, 246), anchor="lm")

    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    composed.save(args.out)
    print(f"[ok] {args.out}  {composed.width}x{composed.height}  病害 {len(dets)} 处")


if __name__ == "__main__":
    main()
