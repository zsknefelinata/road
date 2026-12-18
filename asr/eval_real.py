"""真人录音评测：把文件夹里的 m4a 全部送进识别服务，落盘原始结果。

只负责「收集」，不做判断——判定语言、算 CER、匹配参考句都放在后面两步，
这样一次跑出来的结果可以反复用不同口径重算，不用重跑语音。

用法：
  python eval_real.py --dir "C:/Users/cz717/Desktop/新建文件夹" --json .eval_cache/real_raw.json
"""

import argparse
import json
import mimetypes
import os
import sys
import urllib.request
from pathlib import Path

BASE = os.environ.get("ASR_BASE", "http://127.0.0.1:3100")
EXTS = {".m4a", ".mp3", ".wav", ".webm", ".ogg", ".aac", ".flac"}


def post_audio(path: Path) -> dict:
    """multipart 上传，字段名固定 file（与前端一致）。"""
    boundary = "----evalboundary7f3a"
    ctype = mimetypes.guess_type(path.name)[0] or "audio/mp4"
    head = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n"
    ).encode("utf-8")
    body = head + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"{BASE}/asr",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.loads(r.read().decode("utf-8"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--json", default=".eval_cache/real_raw.json")
    args = ap.parse_args()

    folder = Path(args.dir)
    if not folder.is_dir():
        print(f"目录不存在: {folder}")
        return 2
    files = sorted(p for p in folder.iterdir() if p.suffix.lower() in EXTS)
    if not files:
        print("没找到音频文件")
        return 2

    out = []
    for i, p in enumerate(files, 1):
        try:
            d = post_audio(p)
            out.append(
                {
                    "file": p.name,
                    "bytes": p.stat().st_size,
                    "text": d.get("text", ""),
                    "text_raw": d.get("text_raw", ""),
                    "lang": d.get("lang"),
                    "confidence": d.get("confidence"),
                    "seconds": d.get("seconds"),
                    "snapped": d.get("snapped", []),
                }
            )
            print(f"[{i}/{len(files)}] {p.name} → {d.get('text','')[:40]}")
        except Exception as e:  # 单个文件失败不该中断整批
            out.append({"file": p.name, "error": str(e)})
            print(f"[{i}/{len(files)}] {p.name} → 失败: {e}")

    dst = Path(args.json)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n已写入 {dst}（{len(out)} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
