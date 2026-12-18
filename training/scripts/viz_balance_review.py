"""可视化 mobile_seg → mobile_seg_bal 的削减结果。

输出一张对照图：
- 上排：D00 裂缝图，蓝色实心 = 保留下来的那 1 个实例，灰色细线 = 被削掉的实例
- 下排：D40 坑槽图，原样保留（作为对照）
- 每张图角标写「保留 k / 原有 n」
"""
from __future__ import annotations

import argparse
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

SRC = Path("datasets/mobile_seg")
DST = Path("datasets/mobile_seg_bal")
FONT_CANDIDATES = [
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
]


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
    return ImageFont.load_default()


def parse(lbl: Path) -> list[tuple[int, list[float]]]:
    out = []
    if not lbl.exists():
        return out
    for line in lbl.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) < 7:
            continue
        out.append((int(parts[0]), [float(v) for v in parts[1:]]))
    return out


def to_xy(vals: list[float], w: int, h: int) -> list[tuple[float, float]]:
    return [(vals[i] * w, vals[i + 1] * h) for i in range(0, len(vals) - 1, 2)]


def fit(img: Image.Image, size: tuple[int, int]) -> tuple[Image.Image, float, float, float]:
    """等比缩放进 cell，返回缩放后的图与偏移。"""
    cw, ch = size
    s = min(cw / img.width, ch / img.height)
    nw, nh = int(img.width * s), int(img.height * s)
    canvas = Image.new("RGB", size, (18, 20, 24))
    canvas.paste(img.resize((nw, nh), Image.Resampling.LANCZOS), ((cw - nw) // 2, (ch - nh) // 2))
    return canvas, s, (cw - nw) / 2, (ch - nh) / 2


def draw_case(path_stem: str, split: str, cell: tuple[int, int]) -> Image.Image | None:
    img_path = None
    for ext in (".jpg", ".jpeg", ".png", ".bmp", ".JPG"):
        p = SRC / "images" / split / (path_stem + ext)
        if p.exists():
            img_path = p
            break
    if img_path is None:
        return None

    img = Image.open(img_path).convert("RGB")
    w, h = img.size
    old = parse(SRC / "labels" / split / (path_stem + ".txt"))
    new = parse(DST / "labels" / split / (path_stem + ".txt"))
    new_keys = {tuple(v) for _, v in new}

    canvas, s, ox, oy = fit(img, cell)
    dr = ImageDraw.Draw(canvas, "RGBA")

    for cls, vals in old:
        pts = [(x * s + ox, y * s + oy) for x, y in to_xy(vals, w, h)]
        if len(pts) < 3:
            continue
        if tuple(vals) in new_keys:
            dr.polygon(pts, fill=(0, 160, 255, 90))
            dr.line(pts + [pts[0]], fill=(0, 200, 255, 255), width=3)
        else:
            dr.line(pts + [pts[0]], fill=(255, 255, 255, 130), width=2)

    n_old = len(old)
    n_new = len(new)
    font = load_font(20)
    tag = f"保留 {n_new} / 原有 {n_old}" if n_old != n_new else f"原样保留 {n_new}"
    tw = dr.textlength(tag, font=font)
    dr.rectangle([6, 6, 6 + tw + 14, 38], fill=(0, 0, 0, 190))
    dr.text((13, 11), tag, font=font, fill=(255, 255, 255))
    return canvas


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="training/viz/dataset_review.jpg")
    ap.add_argument("--cols", type=int, default=4)
    ap.add_argument("--cell", type=int, default=300)
    args = ap.parse_args()

    split = "train"
    rows: list[tuple[str, list[str]]] = []

    # D00：优先挑「原本实例最多」的图，最能看出削减幅度
    d00 = []
    for lbl in sorted((SRC / "labels" / split).glob("*.txt")):
        items = parse(lbl)
        if items and all(c == 0 for c, _ in items):
            d00.append((len(items), lbl.stem))
    d00.sort(reverse=True)
    pick_d00 = [s for _, s in d00[:6]]
    rng = random.Random(7)
    pool = [s for _, s in d00[6:]]
    pick_d00 += rng.sample(pool, min(2, len(pool)))
    rows.append(("D00 纵向裂缝（削减后）", pick_d00))

    # D40：原样保留，随机取 4 张
    d40 = [l.stem for l in sorted((SRC / "labels" / split).glob("*.txt"))
           if (lambda it: it and all(c == 1 for c, _ in it))(parse(l))]
    rows.append(("D40 坑槽（未改动）", rng.sample(d40, min(args.cols, len(d40)))))

    cell = (args.cell, args.cell)
    cols = args.cols
    head_h, gap, cap_h = 46, 10, 40
    n_rows = sum(1 for _, items in rows if items)
    W = cols * cell[0] + (cols + 1) * gap
    H = n_rows * (head_h + cell[1] + cap_h) + (n_rows + 1) * gap
    out = Image.new("RGB", (W, H), (12, 14, 18))
    dr = ImageDraw.Draw(out)
    hfont, cfont = load_font(24), load_font(17)

    y = gap
    for title, items in rows:
        if not items:
            continue
        dr.text((gap, y + 8), title, font=hfont, fill=(255, 255, 255))
        y += head_h
        for i, stem in enumerate(items[:cols]):
            cell_img = draw_case(stem, split, cell)
            if cell_img is None:
                continue
            x = gap + i * (cell[0] + gap)
            out.paste(cell_img, (x, y))
            dr.text((x + 2, y + cell[1] + 8), stem[:26], font=cfont, fill=(140, 150, 165))
        y += cell[1] + cap_h + gap

    outp = Path(args.out)
    outp.parent.mkdir(parents=True, exist_ok=True)
    out.save(outp, quality=92)
    print(f"[✓] {outp}  {out.width}x{out.height}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
