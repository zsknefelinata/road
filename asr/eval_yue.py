# -*- coding: utf-8 -*-
"""粤语识别评测：用粤语 TTS 造音，按字错率（CER）打分。

为什么要有这个脚本：
  1. 真人现场录音还没到（清单在 文档/语音评测录音清单_v1.0.md），在那之前
     「粤语不准」只是一句感受，谁也说不清改完是变好还是变坏。
  2. 同一批句子固定不变、音频固定不变，改动前后各跑一次，CER 涨跌就是结论。
  3. 能顺带回答一个关键问题：普通话解码（zh）与粤语解码（yue）到底差多少，
     前端默认发 zh 是不是一个错误默认值。

必须说清的局限（不要拿这些数字对外宣称准确率）：
  TTS 音频干净、无口音、无风噪车噪，CER 一定优于现场。它测的是**引擎在粤语上的
  相对能力**与**改动的方向性**，不是现场可用性。现场数字要等真人录音。

用法：
  python eval_yue.py                 # 跑全部 20 句 × 3 种模式
  python eval_yue.py --modes zh yue  # 只跑部分模式
  python eval_yue.py --limit 5       # 先抽 5 句冒烟
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
import uuid
from pathlib import Path

BASE = os.environ.get("ASR_BASE", "http://127.0.0.1:3100")
CACHE = Path(__file__).with_name(".eval_cache")
CACHE.mkdir(exist_ok=True)
VOICE = "zh-HK-HiuGaaiNeural"  # 粤语女声

# 与 文档/语音评测录音清单_v1.0.md 的 yue-01 ~ yue-20 逐条对应。
# 改这里必须同步改清单，否则真人录音录的东西和评测集不是一回事。
CASES: list[tuple[str, str]] = [
    ("yue-01", "呢条路有好多龟裂，应该点样处理？"),
    ("yue-02", "坑槽修补用咩材料最好？"),
    ("yue-03", "灌缝胶同普通沥青有咩分别？"),
    ("yue-04", "微表处适合用喺边种路面？"),
    ("yue-05", "路面车辙有十毫米深，仲使唔使铣刨？"),
    ("yue-06", "弯沉检测几时做一次？"),
    ("yue-07", "条路有好多鸡爪裂，密密麻麻咁，系咪要重铺？"),
    ("yue-08", "前面有个大窿，车揸过去好跣，点算好？"),
    ("yue-09", "落雨天路边积咗好多水，个氹一直唔干，系排水有问题？"),
    ("yue-10", "路面甩晒皮，一块块咁跌落嚟，系咩原因？"),
    ("yue-11", "桥驳位好跳，车经过成日咚一声，系咪有安全隐患？"),
    ("yue-12", "渠盖凸起咗两寸，电单车经过好危险，边个部门负责？"),
    ("yue-13", "呢度啲石屎烂晒，钢筋都露出嚟，要点样处理？"),
    ("yue-14", "掘完路复原得咁差，凹凸不平，可以要求重做吗？"),
    ("yue-15", "三公里长、七米宽，铺四厘米AC-13，要几多吨沥青？"),
    ("yue-16", "一百平方嘅坑槽，冷补料大概要几多公斤？"),
    ("yue-17", "呢单工程用咗五吨柴油，碳排放点样计？"),
    ("yue-18", "路面平整度合格率要达到几多先算合格？"),
    ("yue-19", "路面出现唧泥现象，即系有水从裂缝唧出嚟，点样根治？"),
    ("yue-20", "呢条路沉陷咗好耐，唔系沉降咁简单，系咪路基出问题？"),
]

# ── 留出集（held-out）────────────────────────────────────────
#
# 为什么必须有这一套：主集 20 句是归纳同音纠错规则的**来源**，规则就是照它的错处
# 一条条写的。拿它自己再测，CER 一定能压到 0，但那只是背下来了，不能说明现场也准。
# 留出集换了问法、换了术语（唧浆、拥包、压实度、检查井、雨水口、PCI、桥头跳车），
# 规则完全没为它们调过——它掉了多少才是真话。
HELD_OUT: list[tuple[str, str]] = [
    ("yue-h01", "呢段路唧浆好犀利，底下可能掏空咗，点样查？"),
    ("yue-h02", "波浪拥包系咩原因造成？要唔要即刻整？"),
    ("yue-h03", "泛油咁严重，可唔可以直接洒碎石？"),
    ("yue-h04", "横向裂缝同纵向裂缝嘅处理方法有咩唔同？"),
    ("yue-h05", "压实度唔够，系咪要重新碾压？"),
    ("yue-h06", "超薄罩面一平方米大概几多钱？"),
    ("yue-h07", "检查井周边凹陷，车过好震，点样修？"),
    ("yue-h08", "排水唔畅，雨水口塞咗，要点清理？"),
    ("yue-h09", "PCI得六十分，系咪要大修？"),
    ("yue-h10", "灌缝之前要唔要先开槽？"),
    ("yue-h11", "呢条桥头跳车好犀利，系咪搭板烂咗？"),
    ("yue-h12", "微表处做完几耐可以通车？"),
    ("yue-h13", "沥青混合料出厂温度要控制喺几多度？"),
    ("yue-h14", "路缘石撞烂咗，换一段要几多人工？"),
]


PUNCT = re.compile(r"[\s，。！？、；：“”‘’（）《》【】…—\-·,.!?;:'\"()\[\]<>/\\|@#$%^&*+=~`]")


def norm(s: str) -> str:
    """比对前统一：去标点空白、英文小写。不去同音字、不做同义替换——
    评测只看「听成了什么」，任何归一化都在替模型撒谎。"""
    return PUNCT.sub("", s or "").lower()


def cer(ref: str, hyp: str) -> float:
    """字错率 = 编辑距离 / 参考长度。"""
    r, h = norm(ref), norm(hyp)
    if not r:
        return 0.0 if not h else 1.0
    prev = list(range(len(h) + 1))
    for i, rc in enumerate(r, 1):
        cur = [i]
        for j, hc in enumerate(h, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (rc != hc)))
        prev = cur
    return prev[-1] / len(r)


def tts(text: str, cid: str) -> bytes:
    f = CACHE / f"{cid}.mp3"
    if f.exists() and f.stat().st_size > 1000:
        return f.read_bytes()
    body = json.dumps({"text": text, "voice": VOICE, "rate": "+0%"}).encode()
    req = urllib.request.Request(
        f"{BASE}/tts", data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        audio = r.read()
    f.write_bytes(audio)
    return audio


def asr(audio: bytes, lang: str) -> dict:
    key = uuid.uuid4().hex
    boundary = "----ev" + key
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"lang\"\r\n\r\n{lang}\r\n",
    ]
    pre = "".join(parts).encode()
    head = (
        f"--{boundary}\r\n"
        f"Content-Disposition: form-data; name=\"file\"; filename=\"a.mp3\"\r\n"
        f"Content-Type: audio/mpeg\r\n\r\n"
    ).encode()
    body = pre + head + audio + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"{BASE}/asr",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--modes", nargs="+", default=["zh", "yue", "auto"])
    ap.add_argument("--set", choices=["main", "held"], default="main")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--json", default="")
    args = ap.parse_args()

    pool = CASES if args.set == "main" else HELD_OUT
    cases = pool[: args.limit] if args.limit else pool
    print(f"评测集：{args.set}（{len(cases)} 条）")
    report: dict[str, list] = {}
    ff = 0.0

    for mode in args.modes:
        rows = []
        tot = 0.0
        print(f"\n=== mode={mode} ===")
        print(f"{'编号':<8}{'CER':>7}  {'识别结果'}")
        for cid, ref in cases:
            audio = tts(ref, cid)
            d = asr(audio, mode)
            e = cer(ref, d.get("text", ""))
            tot += e
            if e > 0.999:
                ff += 1
            rows.append({"id": cid, "ref": ref, "hyp": d.get("text", ""),
                         "cer": round(e, 4), "lang": d.get("lang"),
                         "lang_prob": d.get("lang_prob"),
                         "conf": d.get("confidence"), "sec": d.get("seconds")})
            print(f"{cid:<8}{e * 100:6.1f}%  {d.get('text', '')}")
        avg = tot / max(len(cases), 1)
        report[mode] = rows
        print(f"→ 平均 CER {avg * 100:.1f}%（{len(cases)} 条）")

    if args.json:
        Path(args.json).write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"\n明细已写入 {args.json}")

    # 捷径摘要：哪种模式最省错
    print("\n=== 汇总 ===")
    for mode, rows in report.items():
        avg = sum(r["cer"] for r in rows) / max(len(rows), 1)
        print(f"{mode:<6} 平均 CER {avg * 100:5.1f}%   最差 {max(r['cer'] for r in rows) * 100:.0f}%")
    return 0


if __name__ == "__main__":
    sys.exit(main())
