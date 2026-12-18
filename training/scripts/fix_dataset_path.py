#!/usr/bin/env python3
"""
把 data.yaml 里的 path 改成本机实际绝对路径。

数据集目录被拷贝到别的机器/别的盘之后，data.yaml 里写死的绝对路径会失效，
ultralytics 会报 "Dataset not found"。运行本脚本即可就地修正。

用法：
  python fix_dataset_path.py datasets/delivery
  python fix_dataset_path.py datasets/delivery --dry-run
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("root", help="包含若干 data.yaml 的目录")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    yamls = sorted(root.rglob("data.yaml"))
    if not yamls:
        print(f"未找到 data.yaml: {root}")
        return 1

    for yml in yamls:
        dataset_dir = yml.parent.resolve()
        text = yml.read_text(encoding="utf-8")
        new_text = re.sub(r"(?m)^path:.*$", f"path: {dataset_dir.as_posix()}", text)
        changed = new_text != text
        print(f"{'[需修改]' if changed else '[已正确]'} {yml}")
        print(f"    path -> {dataset_dir.as_posix()}")
        if changed and not args.dry_run:
            yml.write_text(new_text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
