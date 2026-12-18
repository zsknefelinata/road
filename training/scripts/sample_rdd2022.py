#!/usr/bin/env python3
"""
在低带宽下按类别均衡抽取 RDD2022 子集（YOLO 检测格式）。

思路：标签文件体积极小（几百字节），先批量拉标签、解析出每个类别的分布，
再只挑需要的图片下载，避免把几个 GB 的图像全拉一遍。

用法：
  python sample_rdd2022.py --repo ashmeera/rdd2022-yolo --country China_Drone \
      --per-class 120 --out datasets/_raw/rdd_sample
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

MIRROR = os.environ.get("HF_MIRROR", "https://hf-mirror.com")
UA = {"User-Agent": "Mozilla/5.0 (compatible; dataset-fetch/1.0)"}
CLASSES = ["D00", "D10", "D20", "D40"]


def get(url: str, timeout: int = 60, retries: int = 4) -> bytes | None:
    for a in range(retries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception:  # noqa: BLE001
            time.sleep(1.5 * (a + 1))
    return None


def siblings(repo: str) -> list[str]:
    raw = get(f"{MIRROR}/api/datasets/{repo}", timeout=120)
    if not raw:
        raise SystemExit("无法获取仓库清单")
    d = json.loads(raw)
    return [x["rfilename"] for x in (d.get("siblings") or [])]


def fetch_one(repo: str, rel: str, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 0:
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    data = get(f"{MIRROR}/datasets/{repo}/resolve/main/{rel}", timeout=120)
    if data is None:
        return False
    dest.write_bytes(data)
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="ashmeera/rdd2022-yolo")
    ap.add_argument("--country", default="China_Drone")
    ap.add_argument("--per-class", type=int, default=120, help="每类最多取多少张图")
    ap.add_argument("--label-scan", type=int, default=1200, help="最多扫描多少个标签文件")
    ap.add_argument("--out", required=True)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--label-workers", type=int, default=20, help="标签文件很小，瓶颈在往返延迟，需要高并发")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument(
        "--id-map",
        default="1:D00,2:D10,3:D20,4:D40",
        help="仓库类别 id 到标准类名的映射，ashmeera 版为 6 类，id 与 RDD 标准顺序不同",
    )
    args = ap.parse_args()
    args.id_map = {
        int(k): v.strip() for k, v in (p.split(":") for p in args.id_map.split(",") if p.strip())
    }

    out = Path(args.out).resolve()
    files = siblings(args.repo)
    labels = [f for f in files if f.startswith(f"{args.country}/labels/") and f.endswith(".txt")]
    if not labels:
        raise SystemExit(f"{args.country} 下没有标签文件")

    random.Random(args.seed).shuffle(labels)
    scan = labels[: args.label_scan]
    print(f"扫描 {len(scan)}/{len(labels)} 个标签文件...", flush=True)

    # 拉标签（小文件，并发 8）
    (out / "labels").mkdir(parents=True, exist_ok=True)
    ok = 0
    with ThreadPoolExecutor(max_workers=args.label_workers) as pool:
        futs = {
            pool.submit(fetch_one, args.repo, rel, out / "labels" / Path(rel).name): rel
            for rel in scan
        }
        for fut in as_completed(futs):
            if fut.result():
                ok += 1
    print(f"标签下载成功 {ok}/{len(scan)}", flush=True)

    # 解析每个标签包含哪些类别
    # 注意：不同仓库的类别 id 不一致。ashmeera 版是 6 类
    # （0 Block crack, 1 D00, 2 D10, 3 D20, 4 D40, 5 Repair），
    # 不能假设 0..3 就是 D00/D10/D20/D40，所以映射必须显式给出。
    by_class: dict[str, list[str]] = {c: [] for c in args.id_map.values()}
    for lp in sorted((out / "labels").glob("*.txt")):
        txt = lp.read_text(errors="ignore")
        ids = set()
        for line in txt.splitlines():
            p = line.split()
            if p:
                ids.add(int(float(p[0])))
        for rid, cname in args.id_map.items():
            if rid in ids:
                by_class[cname].append(lp.stem)

    print("类别可用图片数:", {c: len(v) for c, v in by_class.items()}, flush=True)

    # 均衡选图（同一张图可能被多类选中，去重）
    picked: set[str] = set()
    for c in by_class:
        cand = by_class[c][:]
        random.Random(args.seed).shuffle(cand)
        picked.update(cand[: args.per_class])
    print(f"选图 {len(picked)} 张", flush=True)

    # 下载对应图片（路径要从 labels 里还原成 images）
    img_index = {Path(f).stem: f for f in files if f.startswith(f"{args.country}/images/")}
    got = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {}
        for stem in picked:
            rel = img_index.get(stem)
            if not rel:
                continue
            futs[pool.submit(fetch_one, args.repo, rel, out / "images" / Path(rel).name)] = rel
        for n, fut in enumerate(as_completed(futs), 1):
            if fut.result():
                got += 1
            if n % 50 == 0:
                print(f"  图片 {n}/{len(futs)}", flush=True)

    # 统计一致性：没配到图片的标签留着不影响构建（构建脚本只处理有图的样本），
    # 不做删除，避免误删已下载的有效标注。
    keep = {p.stem for p in (out / "images").glob("*.jpg")}
    lbl = list((out / "labels").glob("*.txt"))
    paired = sum(1 for lp in lbl if lp.stem in keep)

    print(f"完成：图片 {got} 张，标签 {len(lbl)} 个（其中 {paired} 个有对应图片）→ {out}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
