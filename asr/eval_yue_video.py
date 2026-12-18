"""真人粤语视频（mp4）批量评测：抽音轨 → 送 3100 识别 → 输出结果。

用法：
    python eval_yue_video.py --dir "C:/Users/cz717/Desktop/新建文件夹" --modes yue zh auto
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import av

ASR_URL = "http://127.0.0.1:3100/asr"


def extract_wav(mp4: Path, out: Path) -> None:
    """用 PyAV 把视频里的音轨抽成 16k 单声道 wav。"""
    import wave

    with wave.open(str(out), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        with av.open(str(mp4)) as container:
            stream = next((s for s in container.streams if s.type == "audio"), None)
            if stream is None:
                raise RuntimeError("无音轨")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            for frame in container.decode(stream):
                for rf in resampler.resample(frame):
                    wf.writeframes(rf.to_ndarray().tobytes())


def post_asr(wav: Path, lang: str, timeout: int = 120) -> dict:
    boundary = "----evalboundary"
    body = b""
    body += f"--{boundary}\r\n".encode()
    body += b'Content-Disposition: form-data; name="file"; filename="a.wav"\r\n'
    body += b"Content-Type: audio/wav\r\n\r\n"
    body += wav.read_bytes()
    body += f"\r\n--{boundary}\r\n".encode()
    body += b'Content-Disposition: form-data; name="lang"\r\n\r\n'
    body += lang.encode()
    body += f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        ASR_URL,
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--modes", nargs="+", default=["yue", "zh", "auto"])
    ap.add_argument("--json", default="")
    args = ap.parse_args()

    files = sorted(Path(args.dir).glob("*.mp4"))
    if not files:
        print("无 mp4 文件")
        return

    results: dict[str, list[dict]] = {m: [] for m in args.modes}
    tmp = Path(tempfile.mkdtemp(prefix="asr_video_"))
    try:
        for i, f in enumerate(files, 1):
            wav = tmp / f"{f.stem}.wav"
            extract_wav(f, wav)
            for m in args.modes:
                try:
                    r = post_asr(wav, m)
                except Exception as e:  # noqa: BLE001
                    r = {"error": str(e)}
                results[m].append(
                    {
                        "file": f.name,
                        "text": r.get("text", ""),
                        "text_zh": r.get("text_zh", ""),
                        "lang": r.get("lang", ""),
                        "seconds": r.get("seconds", 0),
                        "confidence": r.get("confidence"),
                        "snapped": r.get("snapped"),
                        "phonetic": r.get("phonetic"),
                        "error": r.get("error", ""),
                    }
                )
            print(f"[{i}/{len(files)}] {f.name[:12]}  done")
    finally:
        for p in tmp.glob("*"):
            p.unlink(missing_ok=True)
        tmp.rmdir()

    for m, rows in results.items():
        print(f"\n=== mode={m} ===")
        for r in rows:
            print(f"{r['file'][:10]}: {r['text']}")
    if args.json:
        Path(args.json).write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
