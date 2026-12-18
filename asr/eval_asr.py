"""语音识别评测：算 CER（字错误率），把「准不准」变成一个数。

为什么需要：此前只有 2 个样本，只能肉眼判断「对了/错了」。
有了 40 条现场录音 + 人工转写，才能说清「粤语 CER 从 X 降到 Y」，
也才能在换引擎、调热词后证明没有回退。

用法：
    # 1) 先把录音放到 asr/eval/audio/（文件名带参考文本，见 manifest 说明）
    # 2) 跑评测（需要 asr 服务在 3100 端口运行）
    .venv-sv\\Scripts\\python.exe eval_asr.py
    .venv-sv\\Scripts\\python.exe eval_asr.py --lang yue     # 只跑粤语
    .venv-sv\\Scripts\\python.exe eval_asr.py --engine whisper  # 对比引擎

参考文本从文件名提取：括号/冒号/竖线后的内容即用户说的那句话，
所以不需要额外维护一份转写表——文件名本身就是标注。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
AUDIO_DIR = os.path.join(BASE_DIR, "eval", "audio")
ASR_URL = os.environ.get("ASR_URL", "http://127.0.0.1:3100")


def reference_from_name(filename: str) -> str:
    """从文件名提取参考文本。

    录音文件名形如「粤语1（路上有很多裂纹 应该怎么修补）.m4a」，
    括号/冒号/竖线之后、扩展名之前的部分就是人工转写。
    没有分隔符时退回整段文件名（去扩展名与序号）。

    容错：有的文件名括号是空的（如「粤语4（）铣刨重铺…）.m4a」），
    括号里的内容还带着右括号——这时取不到有效文本，要退回冒号/整段，
    否则会把「（）铣刨重铺适合什么情况）」整串当参考文本，CER 直接爆表。
    """
    stem = os.path.splitext(filename)[0]
    # 系统下载/转存常给副本加「(1)(2)」，这是副本号不是转写，先摘掉，
    # 否则会被当成参考文本的一部分（「…什么情况」变成「…什么情况1」，白扣一个字）
    stem = re.sub(r"\s*[（(]\d+[）)]\s*$", "", stem).strip()

    # 没有标注的文件要认出来，别硬算：
    # 手机导出的录音常叫「新录音 7」或一串 32 位哈希，这些名字里没有转写。
    # 不识别的话，文件名会被当成参考文本，CER 直接 100% —— 看起来像「全错」，
    # 其实是「没标注」，比数字难看更糟的是它会把平均分一起拖下去。
    if re.fullmatch(r"[0-9a-f]{16,}", stem) or re.fullmatch(r"(新)?录音\s*\d*", stem):
        return ""

    text = ""

    # 优先取最后一个括号内的内容
    m = re.findall(r"[（(]([^（）()]*)[）)]", stem)
    if m:
        text = max(m, key=len).strip()

    # 括号为空或残留右括号时，退回冒号/竖线之后的内容
    if len(text) < 2:
        m2 = re.split(r"[:：|｜]", stem, maxsplit=1)
        text = m2[1] if len(m2) > 1 else stem

    # 去掉残留的序号、竖线、空括号
    text = re.sub(r"^\s*[|｜]\s*", "", text)
    text = re.sub(r"[（）()]", "", text)
    text = re.sub(r"^(粤语|普通话|普)\s*\d*\s*[:：]?\s*", "", text)
    return text.strip()


def normalize(s: str) -> str:
    """比对前统一：去标点、去空白、英文小写。

    标点不算错：ASR 加不加句号、逗号跟准确率无关，
    算进去只会让 CER 被标点噪声淹没。
    """
    s = re.sub(r"[，。！？、；：,.!?;:\"'“”‘’（）()《》【】\[\]…—\-|｜\s]", "", s)
    return s.lower()


def edit_distance(a: str, b: str) -> int:
    """标准编辑距离（Levenshtein）。"""
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i]
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost))
        prev = cur
    return prev[len(b)]


def cer(ref: str, hyp: str) -> float:
    r, h = normalize(ref), normalize(hyp)
    if not r:
        return 0.0 if not h else 1.0
    return edit_distance(r, h) / len(r)


def call_asr(path: str, lang: str, engine: str | None = None) -> dict:
    """把音频发给本地识别服务。

    用 multipart/form-data 手写而不是 requests：评测脚本要能在
    最小依赖下跑（服务本身已经装了 fastapi，但评测不该再拉一个 requests）。
    """
    boundary = f"----eval{uuid.uuid4().hex}"
    with open(path, "rb") as f:
        audio = f.read()

    parts: list[bytes] = []
    parts.append(f"--{boundary}\r\n".encode())
    parts.append(
        f'Content-Disposition: form-data; name="file"; filename="{os.path.basename(path)}"\r\n'.encode("utf-8")
    )
    parts.append(b"Content-Type: application/octet-stream\r\n\r\n")
    parts.append(audio)
    parts.append(b"\r\n")
    parts.append(f"--{boundary}\r\n".encode())
    parts.append(b'Content-Disposition: form-data; name="lang"\r\n\r\n')
    parts.append(lang.encode())
    parts.append(b"\r\n")
    if engine:
        parts.append(f"--{boundary}\r\n".encode())
        parts.append(b'Content-Disposition: form-data; name="engine"\r\n\r\n')
        parts.append(engine.encode())
        parts.append(b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    body = b"".join(parts)

    req = urllib.request.Request(
        f"{ASR_URL}/asr",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lang", default="all", help="yue / zh / all")
    ap.add_argument("--engine", default=None, help="sensevoice / whisper（传给服务做对照）")
    ap.add_argument("--dir", default=AUDIO_DIR)
    ap.add_argument("--json", default=os.path.join(BASE_DIR, "eval", "result.json"))
    args = ap.parse_args()

    if not os.path.isdir(args.dir):
        print(f"找不到音频目录：{args.dir}")
        print("请把录音（.m4a/.mp3/.wav/.webm）放到该目录下，文件名里带参考文本。")
        return 2

    # 允许按风格分子目录（yue-clean / yue-spoken / zh-*），一层深度足够：
    # 清晰朗读版和现场口语版混在一起算 CER 会把两件事的结论都搅浑。
    # 用绝对路径收集、用相对路径显示：Windows 上 os.walk 的 root 写法
    # 与传进来的相对路径大小写/分隔符不一定一致，拼接很容易拼出双层目录。
    root_dir = os.path.abspath(args.dir)
    files = sorted(
        os.path.relpath(os.path.join(walk_root, f), root_dir)
        for walk_root, _dirs, names in os.walk(root_dir)
        for f in names
        if f.lower().endswith((".m4a", ".mp3", ".wav", ".webm", ".ogg", ".amr"))
    )
    if not files:
        print(f"{args.dir} 里没有音频文件")
        return 2

    # 语种：优先按文件名前缀判断，其次按 --lang 参数
    def lang_of(name: str) -> str:
        if name.startswith("粤语") or name.lower().startswith("yue"):
            return "yue"
        if name.startswith("普通话") or name.startswith("普") or name.lower().startswith("zh"):
            return "zh"
        return "yue" if args.lang == "yue" else "zh"

    rows = []
    for name in files:
        base = os.path.basename(name)
        lang = lang_of(base)
        if args.lang != "all" and lang != args.lang:
            continue
        path = os.path.join(root_dir, name)
        ref = reference_from_name(base)
        t0 = time.time()
        try:
            res = call_asr(path, lang, args.engine)
        except urllib.error.URLError as exc:
            print(f"✖ {name}：识别服务没响应（{exc}）。确认 asr 服务在 3100 端口运行。")
            return 3
        except Exception as exc:  # noqa: BLE001
            print(f"✖ {name}：{exc}")
            continue
        cost = time.time() - t0

        hyp = res.get("text", "")
        # 粤语双轨：检索用的是 text_zh（普通话版本），所以两个都算
        hyp_zh = res.get("text_zh", "") or hyp
        # 没有参考文本的录音只做转写，不算 CER（算了也没有意义，只会把平均分拖低）
        if not ref:
            rows.append(
                {
                    "file": name,
                    "lang": lang,
                    "ref": "",
                    "hyp": hyp,
                    "hyp_zh": hyp_zh,
                    "cer": None,
                    "cer_zh": None,
                    "confidence": res.get("confidence"),
                    "low_conf": res.get("low_conf"),
                    "engine": res.get("engine"),
                    "seconds": round(cost, 2),
                }
            )
            print(f"· [{lang}] 转写 {cost:.1f}s  {base}")
            print(f"    识别：{hyp}")
            continue

        rows.append(
            {
                "file": name,
                "lang": lang,
                "ref": ref,
                "hyp": hyp,
                "hyp_zh": hyp_zh,
                "cer": round(cer(ref, hyp), 4),
                "cer_zh": round(cer(ref, hyp_zh), 4),
                "confidence": res.get("confidence"),
                "low_conf": res.get("low_conf"),
                "engine": res.get("engine"),
                "seconds": round(cost, 2),
            }
        )
        flag = "✓" if rows[-1]["cer"] <= 0.15 else "✖"
        print(f"{flag} [{lang}] CER {rows[-1]['cer']:.0%}  {cost:.1f}s  {base}")
        print(f"    参考：{ref}")
        print(f"    识别：{hyp}")

    if not rows:
        print("没有可评测的样本")
        return 2

    skipped = sum(1 for r in rows if r["cer"] is None)
    if skipped:
        print(f"\n（{skipped} 条没有参考文本，只转写未计分）")
    print("\n=== 汇总 ===")
    summary = {}
    for lang in ("yue", "zh"):
        sub = [r for r in rows if r["lang"] == lang and r["cer"] is not None]
        if not sub:
            continue
        avg = sum(r["cer"] for r in sub) / len(sub)
        avg_zh = sum(r["cer_zh"] for r in sub) / len(sub)
        sec = sum(r["seconds"] for r in sub) / len(sub)
        summary[lang] = {
            "n": len(sub),
            "cer": round(avg, 4),
            "cer_zh": round(avg_zh, 4),
            "avg_seconds": round(sec, 2),
        }
        label = "粤语" if lang == "yue" else "普通话"
        print(f"{label}  n={len(sub)}  CER {avg:.1%}（原话）  {avg_zh:.1%}（普通话版本）  均 {sec:.2f}s/条")

    os.makedirs(os.path.dirname(args.json), exist_ok=True)
    with open(args.json, "w", encoding="utf-8") as f:
        json.dump({"at": time.strftime("%Y-%m-%d %H:%M:%S"), "engine": args.engine or "auto", "summary": summary, "rows": rows}, f, ensure_ascii=False, indent=2)
    print(f"\n明细已写入 {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
