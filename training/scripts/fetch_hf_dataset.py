#!/usr/bin/env python3
"""
从 HuggingFace 镜像（hf-mirror.com）拉取数据集文件。

国内网络直连 huggingface.co 通常不可达，hf-mirror.com 可用但单连接限速，
因此用多线程 + 断点续传。已存在的同尺寸文件会跳过，中断后可重复执行。

用法：
  python fetch_hf_dataset.py --repo ashmeera/rdd2022-yolo --out datasets/_raw/hf/ashmeera_rdd2022_yolo
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

MIRROR = os.environ.get("HF_MIRROR", "https://hf-mirror.com")
UA = {"User-Agent": "Mozilla/5.0 (compatible; dataset-fetch/1.0)"}


def http_get(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def list_files(repo: str, revision: str = "main") -> list[dict]:
    """取仓库完整文件清单。

    注意：/tree?recursive=true 接口会在 ~1000 条处截断，对 RDD2022 这类
    上万文件的仓库会漏掉绝大部分。优先用仓库元数据的 siblings（完整无截断），
    只有拿不到时才回退到 tree 接口。
    """
    try:
        meta = json.loads(http_get(f"{MIRROR}/api/datasets/{repo}", timeout=120))
        sib = meta.get("siblings") or []
        if sib:
            return [{"path": x["rfilename"], "size": 0} for x in sib]
    except Exception:  # noqa: BLE001
        pass
    url = f"{MIRROR}/api/datasets/{repo}/tree/{revision}?recursive=true"
    data = json.loads(http_get(url))
    files = [x for x in data if x.get("type") == "file"]
    if len(files) >= 999:
        files = _walk(repo, revision, "")
    return files


def _walk(repo: str, revision: str, prefix: str) -> list[dict]:
    url = f"{MIRROR}/api/datasets/{repo}/tree/{revision}/{prefix}".rstrip("/")
    out: list[dict] = []
    for x in json.loads(http_get(url)):
        if x.get("type") == "directory":
            out += _walk(repo, revision, x["path"])
        elif x.get("type") == "file":
            out.append(x)
    return out


def download(url: str, dest: Path, size: int, retries: int = 6) -> tuple[bool, str]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    # size 未知（来自 siblings 清单）时只要求文件非空，避免把完整文件当残缺重下
    if dest.exists() and dest.stat().st_size > 0 and (not size or dest.stat().st_size == size):
        return True, "skip"

    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
                while True:
                    chunk = r.read(1 << 16)
                    if not chunk:
                        break
                    f.write(chunk)
            if size and dest.stat().st_size != size:
                raise IOError(f"size mismatch {dest.stat().st_size}/{size}")
            if dest.stat().st_size == 0:
                raise IOError("empty file")
            return True, "ok"
        except Exception as e:  # noqa: BLE001
            if attempt == retries:
                return False, f"{type(e).__name__}: {e}"
            time.sleep(min(2 * attempt, 8))
    return False, "unreachable"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, help="例如 ashmeera/rdd2022-yolo")
    ap.add_argument("--out", required=True, help="本地输出目录")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--include", default="", help="只下载路径包含该子串的文件")
    ap.add_argument("--revision", default="main")
    args = ap.parse_args()

    out = Path(args.out).resolve()
    files = list_files(args.repo, args.revision)
    if args.include:
        files = [f for f in files if args.include in f["path"]]

    total = sum(f.get("size", 0) for f in files)
    print(f"[{args.repo}] {len(files)} 个文件, 共 {total/1048576:.1f} MB → {out}", flush=True)

    done = fail = 0
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {}
        for f in files:
            url = f"{MIRROR}/datasets/{args.repo}/resolve/{args.revision}/{f['path']}"
            fut = pool.submit(download, url, out / f["path"], f.get("size", 0))
            futures[fut] = f["path"]
        for fut in as_completed(futures):
            ok, msg = fut.result()
            if ok:
                done += 1
            else:
                fail += 1
                print(f"  ✗ {futures[fut]}: {msg}", flush=True)
            if (done + fail) % 100 == 0:
                print(f"  进度 {done+fail}/{len(files)}", flush=True)

    dt = time.time() - t0
    print(f"完成: {done} 成功, {fail} 失败, {dt:.0f}s ({total/1048576/max(dt,1):.2f} MB/s)", flush=True)
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
