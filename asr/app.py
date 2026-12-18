"""本地离线语音识别服务。

设计要点（为什么不是一个 `transcribe()` 调用就完事）：

1. **引擎自适应**。默认优先 SenseVoice（FunASR，中文/粤语明显强于 Whisper small），
   环境里没装就自动回落到 faster-whisper。装上即生效，不用改代码、不用改配置。
2. **粤语走两遍再择优**。Whisper 对粤语的典型失败是「把粤语听成普通话再翻成书面语」，
   例如「水氹去唔到水」变成「积水排不出去」。强制 language=yue 又会因为 small 级模型
   粤语词表命中率低而吐空串。所以这里对粤语同时跑 yue 与 zh 两遍，用打分函数挑更像
   用户原话的那份——这是自洽解码（self-consistency）在弱引擎上的实用替代。
3. **参数按短句优化**。现场问句一般 2–8 秒，beam_size=5 的额外耗时可以接受，
   换来的是术语准确率明显提升；同时开 VAD、关跨段上下文，避免「The The The」空转。
4. **输出置信度**。前端要能高亮「这段可能听错了、请确认」，所以返回 avg_logprob
   折算的可读置信度与低置信标记，而不是只给一段文本。

启动：
    asr\\.venv\\Scripts\\python.exe -m uvicorn app:app --host 127.0.0.1 --port 3100
"""

from __future__ import annotations

import asyncio
import io
import os
import re
import time
from typing import Any, Optional

from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

from hotwords import YUE_HOTWORD_PROMPT, ZH_HOTWORD_PROMPT, fix_terms

# 粤语读音纠错（见 phonetic.py）。
# 装不上就整体降级成 no-op：识别主流程不能因为一个纠错插件缺失而不可用。
# 这里用 try 而不是硬依赖，是因为 .venv（whisper 兜底环境）里没装 ToJyutping，
# 那个环境本来就只作应急，不该被一个可选依赖卡住。
try:
    from phonetic import snap_terms as _snap_terms, HAS_JYUTPING as _HAS_JYUTPING, load_terms as _load_terms
except Exception:  # pragma: no cover
    _snap_terms = None
    _HAS_JYUTPING = False
    _load_terms = lambda: []  # noqa: E731

try:  # 繁体 → 简体；没装就原样输出，不阻塞服务
    from opencc import OpenCC

    _cc = OpenCC("t2s")

    def to_simplified(text: str) -> str:
        return _cc.convert(text)

except Exception:  # pragma: no cover

    def to_simplified(text: str) -> str:
        return text


# ── 文本工具（纯函数，可单测）────────────────────────────────
#
# 这三个函数不碰模型、不碰 IO，只吃字符串，所以能被 pytest 直接覆盖。
# 放在这里而不是写进接口里，是因为它们决定了「粤语判没判对」「置信度敢不敢报」，
# 都是最容易被写成玄学的地方，必须有断言盯着。


def _levenshtein(a: str, b: str) -> int:
    """编辑距离。手写而不是引库：只有两轨短句，几十个字符，没必要多一个依赖。"""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _agreement(a: str, b: str) -> float:
    """两遍解码的一致度 = 1 - 归一化编辑距离，0~1。

    这是自洽解码（self-consistency）里最好复算的一项：同一段音频用不同设置解码，
    答案越接近，说明模型越站在自己的判定中心；差得越多，说明这段音频在边界上。
    """
    a, b = (a or "").strip(), (b or "").strip()
    if not a or not b:
        return 0.0
    return max(0.0, 1.0 - _levenshtein(a, b) / max(len(a), len(b)))


def _han_count(text: str) -> int:
    return sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")


def estimate_confidence(
    text: str,
    alt_text: str,
    duration: float,
    avg_logprob: Optional[float] = None,
) -> tuple[float, bool]:
    """给出 0~1 的置信度与「要不要提示用户再确认」。

    只用能当场复算的量，不编造模型概率：
      1. 语速比 = 汉字数 / 语音秒数。正常说话 2.5~7 字/秒；<1.2 是整句大面积漏识别，
         >9 多半是复读机。
      2. 两遍一致度（见 _agreement）。
      3. avg_logprob 只有 faster-whisper 给；SenseVoice 的 CTC 分数不从 generate()
         暴露出来，此时**不参与计算**。
         以前这里写死 -0.3，折算出来恒等于 0.8——任何结果都显示「置信度 80%」，
         low_conf 永远 False，用户看到错字也收不到任何提示。那是个假指标，已删。
    """
    text = (text or "").strip()
    if not text or _han_count(text) == 0:
        return 0.0, True

    han = _han_count(text)
    conf = 0.35

    rate = han / duration if duration > 0.05 else 0.0
    if 1.2 <= rate <= 8.0:
        conf += 0.20          # 语速像正常说话，说明没有整句漏掉
    elif rate > 9.0:
        conf -= 0.15          # 字太密，疑似复读
    elif 0.0 < rate < 1.2:
        conf -= 0.20          # 字太少，疑似漏识别

    if han >= 6:
        conf += 0.10
    if any(w in text for w in DOMAIN_WORDS):
        conf += 0.10
    if alt_text.strip():
        conf += 0.15 * _agreement(text, alt_text)

    if _looks_hallucinated(text):
        conf -= 0.35

    if avg_logprob is not None and avg_logprob < 0.5:
        lp_conf = max(0.0, min(1.0, 1.0 + avg_logprob / 1.5))
        conf = 0.6 * lp_conf + 0.4 * conf

    conf = max(0.0, min(1.0, conf))
    return conf, conf < 0.6


# ── 引擎选择 ────────────────────────────────────────────────

ENGINE_PREF = os.environ.get("ASR_ENGINE", "auto").lower()  # auto | sensevoice | whisper
WHISPER_MODEL = os.environ.get("ASR_MODEL", "small")
WHISPER_COMPUTE = os.environ.get("ASR_COMPUTE", "int8")
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.path.join(BASE_DIR, "models")
LOCAL_WHISPER = os.path.join(MODEL_DIR, WHISPER_MODEL)

# SenseVoice 模型（FunASR 会自动下载到本地缓存，也可用环境变量指定本地目录）
SV_MODEL = os.environ.get("ASR_SV_MODEL", "iic/SenseVoiceSmall")


def _has_sensevoice() -> bool:
    try:
        import funasr  # noqa: F401

        return True
    except Exception:
        return False


ENGINE = "whisper"
if ENGINE_PREF == "sensevoice" or (ENGINE_PREF == "auto" and _has_sensevoice()):
    ENGINE = "sensevoice"


# ── Whisper 后端 ────────────────────────────────────────────

_whisper = None


def _get_whisper():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel

        source = LOCAL_WHISPER if os.path.isdir(LOCAL_WHISPER) else WHISPER_MODEL
        _whisper = WhisperModel(source, device="cpu", compute_type=WHISPER_COMPUTE, download_root=MODEL_DIR)
    return _whisper


def _whisper_run(audio: bytes, language: Optional[str], prompt: Optional[str]):
    segments, info = _get_whisper().transcribe(
        io.BytesIO(audio),
        language=language,
        initial_prompt=prompt or None,
        beam_size=5,
        best_of=5,
        # 温度回退链：低温度贪心，出现重复/低置信就升温重试，抑制复读机
        temperature=[0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
        compression_ratio_threshold=2.4,
        log_prob_threshold=-1.0,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300, "speech_pad_ms": 200},
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
        word_timestamps=False,
    )
    segs = list(segments)  # 生成器必须落地，否则拿不到段级置信度
    raw = "".join(s.text for s in segs).strip()
    logprobs = [s.avg_logprob for s in segs if s.avg_logprob is not None]
    avg_logprob = sum(logprobs) / len(logprobs) if logprobs else -1.0
    no_speech = max([s.no_speech_prob for s in segs], default=1.0)
    return {
        # 统一在出口转简体：粤语解码默认输出繁体，若拿繁体去匹配简体的粤语词组表，
        # 「呢條」「點樣」全都匹配不上，打分与后续纠错会整体失效。
        "text": to_simplified(raw),
        "text_raw": raw,
        "lang": getattr(info, "language", "") or "",
        "lang_prob": float(getattr(info, "language_probability", 0.0) or 0.0),
        "avg_logprob": float(avg_logprob),
        "no_speech": float(no_speech),
        "duration": float(getattr(info, "duration", 0.0) or 0.0),
    }


# ── SenseVoice 后端 ─────────────────────────────────────────

_sv = None


def _get_sensevoice():
    global _sv
    if _sv is None:
        from funasr import AutoModel

        _sv = AutoModel(
            model=SV_MODEL,
            # SenseVoiceSmall 的建模代码随模型分发（model.py），必须允许远程代码，
            # 否则 AutoModel 只会加载到权重、调 generate 时报缺方法。
            trust_remote_code=True,
            vad_model="fsmn-vad",
            vad_kwargs={"max_single_segment_time": 30000},
            device="cpu",
            disable_update=True,
        )
    return _sv


def _decode_av(audio: bytes):
    """用 PyAV 直接解：m4a / webm / ogg / amr / mp3 都能读。

    为什么不能只靠 faster-whisper 的解码器：主引擎 SenseVoice 跑在 `.venv-sv` 里，
    那个环境按设计**不装** faster-whisper（省一份 ctranslate2），于是解码会掉到
    soundfile 那一档，而 libsndfile 读不了 m4a/webm —— 表现就是「录音传上去，
    返回『没听清：可能是音频格式不支持』」，看起来像识别不准，其实是根本没读到音频。
    这条 PyAV 路径不依赖 whisper，两个 venv 都能走。
    """
    import av
    import numpy as np

    chunks = []
    with av.open(io.BytesIO(audio)) as container:
        stream = container.streams.audio[0]
        # 直接在解码端重采样成 16k 单声道，省一次整段转换
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):  # 冲掉重采样器里剩余的尾巴
            chunks.append(out.to_ndarray().reshape(-1))

    if not chunks:
        raise ValueError("音频里没有可解码的声音帧")
    return np.concatenate(chunks).astype("float32")


def _decode_16k(audio: bytes):
    """把任意音频字节解成 16k 单声道 float32。

    三条路依次试：faster-whisper 的解码器 → PyAV → soundfile。
    前两条都走 PyAV，但前者在 SenseVoice 环境里可能不存在，所以显式列出第三条路，
    而不是「失败就静默掉到最容易报错的那一档」。
    """
    try:
        from faster_whisper.audio import decode_audio

        data = decode_audio(io.BytesIO(audio), sampling_rate=16000)
        return data.astype("float32")
    except Exception:
        pass

    try:
        return _decode_av(audio)
    except Exception as exc:
        print(f"[ASR] PyAV 解码失败，改用 soundfile：{exc}")

    import numpy as np
    import soundfile as sf

    data, sr = sf.read(io.BytesIO(audio), dtype="float32", always_2d=False)
    if getattr(data, "ndim", 1) > 1:
        data = data.mean(axis=1)
    if sr != 16000:
        # torchaudio 已在依赖里，不必为一个重采样再装 librosa（会连带拉 numba）
        import torch
        import torchaudio.functional as AF

        data = AF.resample(torch.from_numpy(np.asarray(data, dtype="float32")), sr, 16000).numpy()
    return np.asarray(data, dtype="float32")


def _sensevoice_run(audio: bytes, language: Optional[str], prompt: Optional[str]):
    model = _get_sensevoice()
    data = _decode_16k(audio)
    res = model.generate(
        input=data,
        cache={},
        language=language if language in ("yue", "zh", "en") else "auto",
        use_itn=True,
        batch_size_s=60,
        merge_vad=True,
        merge_length_s=15,
    )
    raw = res[0]["text"] if res else ""
    # SenseVoice 输出带 <|zh|><|NEUTRAL|> 这类标签，去掉
    text = to_simplified(re.sub(r"<\|[^|]*\|>", "", raw).strip())
    return {
        "text": text,
        "lang": language or "auto",
        "lang_prob": 1.0,
        # SenseVoice 的 CTC 分数没有从 generate() 暴露出来。以前这里写 -0.3 让下游
        # 折算出 0.8，等于给每个结果都盖了「80% 可信」的章。现在如实留空，
        # 由 estimate_confidence 按语速比与两遍一致度去算。
        "avg_logprob": None,
        "no_speech": 0.0 if text else 1.0,
        "duration": len(data) / 16000.0,
    }


def _run(audio: bytes, language: Optional[str], prompt: Optional[str]):
    if ENGINE == "sensevoice":
        try:
            return _sensevoice_run(audio, language, prompt)
        except Exception as exc:  # SenseVoice 出错就本单回落到 whisper
            print(f"[ASR] SenseVoice 失败，回落 whisper：{exc}")
    try:
        return _whisper_run(audio, language, prompt)
    except Exception as exc:
        # 非音频文件（用户传错、前端编码失败）走这里。
        # 旧版没有兜底，会直接把 500 抛给前端，界面只显示「识别失败」。
        print(f"[ASR] 解码失败（language={language}）：{exc}")
        return {
            "text": "",
            "text_raw": "",
            "lang": language or "",
            "lang_prob": 0.0,
            "avg_logprob": -3.0,
            "no_speech": 1.0,
        }


# ── 粤语判定与质量打分 ──────────────────────────────────────

# 高信号粤语字：这些字几乎不会出现在普通话书面语里
CANTONESE_STRONG = set("咩嘅咗唔喺嗰嚟咁乜嘢窿氹冧哋畀睇揾啱嘥冇噃嘞囉咯佢攞眯")
# 粤语词组：单看「点」「样」在普通话里也有，成组出现才算粤语
CANTONESE_PHRASES = (
    "呢条", "呢个", "呢度", "呢排", "点样", "点解", "边度", "边个", "几时", "几多",
    "唔使", "唔好", "唔系", "唔够", "系咪", "係咪", "乜嘢", "咁样", "咁多",
    "而家", "依家", "嗰度", "嗰个", "仲有", "啱啱", "一啲", "嗰阵",
)

DOMAIN_WORDS = (
    "路面", "裂缝", "龟裂", "坑槽", "车辙", "沉陷", "松散", "泛油", "唧泥", "脱空",
    "灌缝", "微表处", "封层", "罩面", "铣刨", "重铺", "再生", "挖补", "压浆",
    "沥青", "集料", "冷补料", "灌缝胶", "压实度", "弯沉", "标线", "井盖", "积水",
    "排水", "养护", "修补", "坑洞", "错台", "路肩", "桥头", "隧道",
)

EN_DOMAIN_WORDS = (
    "road", "pavement", "asphalt", "concrete", "crack", "pothole", "rutting", "rut",
    "alligator", "depression", "raveling", "bleeding", "seal", "micro-surfacing",
    "milling", "overlay", "compaction", "maintenance", "repair", "lane", "shoulder",
    "manhole", "drainage", "potholes", "surface", "highway",
)

# Whisper 把粤语"翻译"成普通话书面语时最常留下的痕迹
MANDARIN_REWRITE = re.compile(r"(因此|所以|进行|实施|予以|该路段|据了解|应该怎样|如何处理|用什么材料)")


def cantonese_hits(text: str) -> int:
    """数出这段文本里的粤语特征数量。"""
    hits = sum(1 for ch in text if ch in CANTONESE_STRONG)
    hits += sum(1 for p in CANTONESE_PHRASES if p in text)
    return hits


def _looks_hallucinated(text: str) -> bool:
    """识别结果是不是在「复读」。

    弱模型遇到听不懂的音频（尤其是英文音频被强制按中文解码）会吐出
    「这条路上的检测看起来很危险：碳排放因子：碳排放因子：碳排放因子…」这种循环。
    两字复读已经被 _score 罚过，但四字以上的短语循环没有——这里补上。
    """
    if len(text) < 12:
        return False
    for n in (6, 5, 4):
        counts: dict[str, int] = {}
        for i in range(0, len(text) - n + 1):
            g = text[i : i + n]
            if not g.strip():
                continue
            counts[g] = counts.get(g, 0) + 1
        if counts and max(counts.values()) >= 3:
            return True
    return False


def _score_en(text: str) -> float:
    """英文识别结果的打分。

    为什么不能沿用 _score：那个打分把「汉字占比」当主项，纯英文会被打到 -100，
    于是英文模式下每一份候选都被判为垃圾，直接返回「没听清」。
    英文用另一套信号：词数、字母占比、领域词命中。
    """
    if not text:
        return -100.0
    words = re.findall(r"[A-Za-z][A-Za-z'\-]*", text)
    if not words:
        return -100.0
    letters = sum(1 for ch in text if ch.isalpha())
    score = min(len(text), 80) * 0.05 + len(words) * 0.6 + letters / max(len(text), 1) * 2.0
    low = text.lower()
    score += sum(1.0 for w in EN_DOMAIN_WORDS if w in low)
    # 复读机惩罚
    if len(words) >= 6 and len(set(words)) <= len(words) / 3:
        score -= 3.0
    return score


def _score(text: str, want_cantonese: bool) -> float:
    """给一份转写结果打分：越高越像用户真正说的话。"""
    if not text:
        return -100.0
    han = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    if han == 0:
        return -100.0

    score = 0.0
    score += min(len(text), 40) * 0.1  # 太短多半是漏识别
    score += han / max(len(text), 1) * 2.0  # 汉字占比高更像中文原话

    # 复读机惩罚
    for i in range(0, max(len(text) - 1, 1)):
        unit = text[i : i + 2]
        if len(unit) == 2 and text.count(unit) >= 4:
            score -= 3.0
            break

    # 领域词奖励
    score += sum(1.0 for w in DOMAIN_WORDS if w in text)

    if want_cantonese:
        # 粤语用字/词组是强信号；被改写成书面语是弱信号
        score += cantonese_hits(text) * 0.9
        if MANDARIN_REWRITE.search(text):
            score -= 1.5
    return score


def decide_cantonese(zh_text: str, yue_text: str) -> bool:
    """这段音频该不该按粤语处理。

    原来的判定是 `_score(yue) > _score(zh)`。在 Whisper 上成立，因为两轨会给
    不同的文本（一轨粤语用字、一轨普通话书面语）。但 SenseVoice 的 zh 轨与 yue 轨
    实测**逐字相同**（「呢条路出现坑槽应该点样处理用咩材料修补。」两遍一模一样），
    两个分数自然相等，`>` 不成立 → 粤语被判成普通话，前端标签写着「普通话」。

    分数打平时改看**粤语用字**这个独立证据：句子里有「咩/咗/唔/呢条」这类字就是粤语。
    这比继续比分数可靠，因为分数会被两轨共有的领域词（坑槽、修补）摊平。
    """
    s_zh = _score(zh_text, True)
    s_yue = _score(yue_text, True)
    if s_yue > s_zh + 0.05:
        return True
    if abs(s_yue - s_zh) <= 0.05:
        # 两轨几乎一样：分数没信息量，只能看字面
        return cantonese_hits(yue_text) >= 1
    return False


# ── 服务 ────────────────────────────────────────────────────

app = FastAPI(title="Local ASR", version="2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _sensevoice_venv_exists() -> bool:
    """磁盘上是否有带 SenseVoice 的 .venv-sv。

    用错虚拟环境（.venv，只有 whisper）启动时，当前进程里 import funasr 会失败，
    单看 _has_sensevoice() 会误以为「本机就没装 SenseVoice」而报 degraded=false，
    前端也就不会提示。这里补一层文件检查，把「有主引擎却跑着降级引擎」如实报出来。
    """
    for rel in ((".venv-sv", "Scripts", "python.exe"), (".venv-sv", "bin", "python")):
        if os.path.isfile(os.path.join(BASE_DIR, *rel)):
            return True
    return False


@app.get("/health")
def health():
    sv_ready = _has_sensevoice()
    sv_installed = sv_ready or _sensevoice_venv_exists()
    return {
        "ok": True,
        "engine": ENGINE,
        "sensevoice_available": sv_ready,
        # 环境里装了 SenseVoice 却在跑 whisper，说明启动时用错了虚拟环境
        # （.venv 只有一个兜底引擎，.venv-sv 才有主引擎）。粤语差就是从这儿开始的，
        # 所以要能被前端读出来，而不是让人去猜「是不是没启动」。
        "degraded": bool(sv_installed and ENGINE != "sensevoice"),
        "whisper_model": WHISPER_MODEL,
        "compute": WHISPER_COMPUTE,
        "whisper_loaded": _whisper is not None,
        "tts": HAS_TTS,
        # 粤语读音纠错是否**真的可用**：既要有 ToJyutping，也要有术语表。
        # 只有库没词表时 snap_terms 是空转，之前这里仍报 true，属于报喜不报忧。
        "phonetic": bool(_HAS_JYUTPING and _load_terms()),
        "phonetic_terms": len(_load_terms()),
    }


@app.post("/asr")
async def asr(file: UploadFile = File(...), lang: str = Form("zh")):
    """转写一段音频。

    lang:
      - `zh`   普通话：单遍，带普通话热词
      - `yue`  粤语：跑 yue 与 zh 两遍，双轨输出（原文回显 + 普通话版本供检索）
      - `en`   英语：单遍 en 解码；解不出时退回自动判断（讲中文却按了英文也能接住）
      - `auto` 自动：先自动判语种，判成粤语则走两遍流程

    返回里的 `text` 与 `text_zh` 是刻意分开的：
      - `text`   用户原话（粤语模式下属粤语用字）。回显给用户看，让他确认「我说的是这个」。
      - `text_zh` 普通话等价版本。交给检索与大模型用——知识库的别名、标准、术语都是普通话写法。
    只给一个的话，要么用户觉得「这不是我说的」，要么检索拿粤语用字去匹配普通话词表而失准。
    """
    audio = await file.read()
    if not audio:
        return {"text": "", "text_zh": "", "error": "空音频", "confidence": 0.0, "engine": ENGINE, "low_conf": True}

    started = time.time()
    want = (lang or "zh").lower()
    candidates: list[dict[str, Any]] = []
    yue_res: Optional[dict[str, Any]] = None
    zh_res: Optional[dict[str, Any]] = None

    if want == "yue":
        # 两遍解码，第二遍按引擎选——两个引擎的能力不同，第二遍要买的东西也不同：
        #   whisper   → zh：它会把粤语「翻译」成普通话书面语，这一遍能救术语用字。
        #   sensevoice→ auto：它的 zh 轨与 yue 轨实测逐字相同（跑第二遍等于把同一件事
        #               做两遍，白花一倍时间），改跑 auto 还能拿到一个独立的解码结果，
        #               用来做一致度自检（见 estimate_confidence）。
        second = ("auto", None) if ENGINE == "sensevoice" else ("zh", ZH_HOTWORD_PROMPT)
        for code, prompt in (("yue", YUE_HOTWORD_PROMPT), second):
            try:
                r = _run(audio, code, prompt)
                candidates.append(r)
                if code == "yue":
                    yue_res = r
                else:
                    zh_res = r
            except Exception as exc:
                print(f"[ASR] {code} 解码失败：{exc}")
        target_lang = "yue"
    elif want == "en":
        # 英文只有一遍：强制 en 解码，术语与数字最稳。
        # 解不出东西（录音其实是中文/噪音）时退回自动判断，避免「讲中文按了英文」直接空手而归。
        en_res = _run(audio, "en", None)
        candidates.append(en_res)
        if _score_en(en_res["text"]) < 0 or not en_res["text"].strip():
            retry = _run(audio, None, None)
            candidates.append(retry)
            if _score_en(retry["text"]) > _score_en(en_res["text"]):
                en_res = retry
        target_lang = "en"
    elif want == "auto":
        # 语种判定不靠 Whisper 自带的 language_probability（它几乎总把粤语判成 zh，且置信度报 1.0），
        # 而是利用一个实测很稳的性质：**用 yue 解码普通话音频会返回空串**。
        # 于是「yue 解码非空」就等于「这段音频确实是粤语」，比内置检测可靠得多。
        zh_res = _run(audio, "zh", ZH_HOTWORD_PROMPT)
        candidates.append(zh_res)
        try:
            cand = _run(audio, "yue", YUE_HOTWORD_PROMPT)
            candidates.append(cand)
            if cand["text"] and decide_cantonese(zh_res["text"], cand["text"]):
                yue_res = cand
        except Exception as exc:
            print(f"[ASR] auto→yue 失败：{exc}")
        target_lang = "yue" if yue_res else "zh"
    else:  # zh
        zh_res = _run(audio, "zh", ZH_HOTWORD_PROMPT)
        candidates.append(zh_res)
        # 普通话模式下若结果跑飞（空/复读/其实是英文），退回自动判断再来一次。
        # 重试**不带热词**：热词是中文词表，对英文音频会把模型往中文上带，
        # 实测「The pothole...」被带成「这条路上的泡沫…」，越纠越错。
        if _score(zh_res["text"], False) < 0:
            retry = _run(audio, None, None)
            candidates.append(retry)
            better_cn = _score(retry["text"], False) > _score(zh_res["text"], False)
            better_en = _score_en(retry["text"]) > _score_en(zh_res["text"]) + 5
            if better_cn or better_en:
                zh_res = retry
        target_lang = "zh"
        # 听到的是英文却按中文解码，弱模型会复读中文短语。识别到复读就补一遍英文解码，
        # 英文结果像话就改按英文返回——比把「The pothole…」硬写成「这条路上的检测…」诚实。
        if _looks_hallucinated(zh_res["text"]):
            en_try = _run(audio, "en", None)
            candidates.append(en_try)
            if _score_en(en_try["text"]) > 8:
                zh_res = en_try
                target_lang = "en"

    if not candidates or all(not c["text"] for c in candidates):
        return {
            "text": "",
            "text_zh": "",
            "error": "没听清：可能是音频格式不支持、太短或全是噪音",
            "confidence": 0.0,
            "low_conf": True,
            "engine": ENGINE,
            "candidates": [{"text": c["text"], "lang": c["lang"], "score": 0.0, "cy_hits": 0} for c in candidates],
        }

    # 选主结果：粤语模式且有可用的粤语解码时以它为准（用户要的就是自己的话），
    # 否则取分数最高的那份。
    yue_ok = yue_res is not None and _score(yue_res["text"], True) > -50
    if target_lang == "en":
        best = max(candidates, key=lambda r: _score_en(r["text"]))
    elif target_lang == "yue" and yue_ok:
        best = yue_res
    else:
        best = max(candidates, key=lambda r: _score(r["text"], target_lang == "yue"))

    text = best["text"]  # 已在解码出口转简体
    raw_text = best.get("text_raw", text)
    # 检索用的普通话版本：有 zh 解码就用它，没有就用主结果。
    # 英文模式没有中文轨，直接用原文——英文问题由大模型直接回答，不做中文检索。
    zh_text = (zh_res or best)["text"]

    # 术语纠错要在出口统一做一次：模型只知道「读音像」，不知道「铣刨」才是本行词。
    # 放在这里而不是交给服务端，是因为用户看到的是输入框里的这段字——
    # 让他看到「选铺重铺」再让服务端偷偷改成「铣刨」，他会以为系统在自作主张。
    text = fix_terms(text)
    zh_text = fix_terms(zh_text)

    # 再按粤语读音收敛一次（见 phonetic.py）。
    # 顺序不能颠倒：先按错字表改（确定性高、无副作用），再用读音去纠表里没有的新错法。
    # 这一层只在粤语输入上生效，且不许压到虚词上——理由写在那边的注释里。
    snap_hits: list[dict[str, str]] = []
    if _snap_terms:
        try:
            text2, ch1 = _snap_terms(text)
            zh2, ch2 = _snap_terms(zh_text)
            snap_hits = [{"from": a, "to": b} for a, b in (ch1 + ch2)]
            text, zh_text = text2, zh2
        except Exception as exc:  # 纠错失败不能连累识别
            print(f"[ASR] 读音纠错跳过：{exc}")

    # 中文模式下如果识别出来明显是英文（汉字极少、英文词够多），说明用户其实在讲英语，
    # 就按英文返回，前端会显示成「英语」，而不是硬标成普通话让用户困惑。
    if target_lang == "zh":
        han = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
        if len(text) and han / len(text) < 0.15 and _score_en(text) > 20:
            target_lang = "en"

    # ── 置信度 ──
    # 拿「另一条轨」当自检对象：两遍解码给出不同答案，说明这段音频正卡在模型判定边界上。
    alt = ""
    for c in candidates:
        if c is not best and c["text"].strip():
            alt = c["text"]
            break
    confidence, low_conf = estimate_confidence(
        text, alt, float(best.get("duration") or 0.0), best.get("avg_logprob")
    )
    # 引擎自己报「这段没人说话」时，无论文本算出来多高都要提示
    if float(best.get("no_speech") or 0.0) > 0.6:
        low_conf = True

    return {
        "text": text,
        "text_raw": raw_text,
        "text_zh": zh_text,
        "lang": target_lang,
        "lang_prob": round(best["lang_prob"], 3),
        "confidence": round(confidence, 3),
        "low_conf": bool(low_conf),
        "engine": ENGINE,
        "seconds": round(time.time() - started, 2),
        # 读音纠错动了哪几个词。给出来有两个用处：调试时能看出是模型听错还是被纠正，
        # 攒评测集时可以直接拿这些对子反推还缺哪些术语。
        "snapped": snap_hits,
        # 调试用：两遍候选都带回来，方便对比引擎表现、攒评测集
        "candidates": [
            {
                "text": to_simplified(c["text"]),
                "lang": c["lang"],
                "score": round(_score(c["text"], True), 2),
                "cy_hits": cantonese_hits(c["text"]),
            }
            for c in candidates
        ],
    }


# ── 语音合成（edge-tts）────────────────────────────────────
#
# 为什么放在这个服务里：ASR 已经是一个常驻的本地 FastAPI，端口、启动脚本、
# 开机自启都是现成的；再起一个服务，用户就要多记一个端口、多一个可能忘记启动的东西。
# edge-tts 是微软的在线 Neural 语音，免费、无需 key，音质明显好于系统自带语音。
try:
    import edge_tts

    HAS_TTS = True
except Exception:  # pragma: no cover
    HAS_TTS = False

# 只放行白名单音色：这个接口对局域网开放，不能让调用方传任意 voice 名去探测
TTS_VOICES = {
    "zh-CN-XiaoxiaoNeural",  # 普通话女声（默认，最自然）
    "zh-CN-XiaoyiNeural",    # 普通话女声（更年轻）
    "zh-CN-YunxiNeural",     # 普通话男声
    "zh-CN-YunjianNeural",   # 普通话男声（更沉稳）
    "zh-HK-HiuGaaiNeural",   # 粤语女声
    "zh-HK-WanLungNeural",   # 粤语男声
    "en-US-AriaNeural",      # 英文女声
    "en-US-GuyNeural",       # 英文男声
}
DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural"
RATE_RE = re.compile(r"^[+-]\d{1,2}%$")


# 合成参数。
#
# 为什么盯「第一块音频」而不是整段超时：
# 实测首块音频中位 3.5 秒、偶尔到 12 秒，而整段（含长句）可以到 15 秒。
# 原来整段限时 12 秒，于是「首块正常、后面还在出数据」的长句也会被拦腰掐断。
# 10 秒这个数是从 19 次实测里定的：中位 3.5s、九成在 6s 内，
# 只有连接真僵住才会超过 10 秒——这时立刻重握比干等更划算。
# 反过来，一开始把上限设成 4.5 秒是错的：那会把正常请求杀掉重来，
# 实测反而把一段 4 秒能好的合成拖成 21 秒。
_TTS_FIRST_AUDIO = 10.0
_TTS_TOTAL = 40.0
# 两次就够：第一次僵住重握，第二次还僵住多半是上游整体在抖，
# 换成浏览器朗读也比让用户干等第三次强。前端自己还会再兜一层。
_TTS_ATTEMPTS = 2
_TTS_BACKOFF = (0.4,)
# 同时最多三路：前端会预取后面两三段。
# 实测并发 3 路首块中位 3.2s、最长 6.1s，比串行的「最长 9.5s」还稳——
# 说明微软那边没有按并发限流，多开反而摊薄了单次抖动。
_TTS_SEM = asyncio.Semaphore(3)


async def _synth_once(text: str, voice: str, rate: str) -> bytes:
    """合成一次。首块音频超时就抛 asyncio.TimeoutError，交给调用方重握。

    一旦开始出数据，就不再按「首块 10 秒」卡它——长句合成本来就慢，
    后面按整段 40 秒的总额度给，不要把正在正常产出的请求打断。
    """
    buf = bytearray()
    stream = edge_tts.Communicate(text, voice, rate=rate).stream()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _TTS_TOTAL
    try:
        while True:
            limit = _TTS_FIRST_AUDIO if not buf else max(1.0, min(10.0, deadline - loop.time()))
            try:
                chunk = await asyncio.wait_for(stream.__anext__(), timeout=limit)
            except StopAsyncIteration:
                break
            if chunk.get("type") == "audio" and chunk.get("data"):
                buf.extend(chunk["data"])
            if loop.time() > deadline:
                break
    finally:
        try:
            await stream.aclose()
        except Exception:
            pass
    return bytes(buf)


@app.post("/tts")
async def tts(payload: dict):
    """把一段文字念成 mp3。

    入参用 POST 而不是 GET：一段 800 字的中文放进 query string，百分号编码后
    长度轻松超过浏览器/代理的 URL 上限（约 2KB），会被截断成半句话。
    """
    text = str(payload.get("text") or "").strip()
    voice = str(payload.get("voice") or DEFAULT_VOICE)
    rate = str(payload.get("rate") or "+0%")
    if not text:
        return JSONResponse({"error": "空文本"}, status_code=400)
    if len(text) > 1200:
        text = text[:1200]
    if voice not in TTS_VOICES:
        voice = DEFAULT_VOICE
    if not RATE_RE.match(rate):
        rate = "+0%"
    if not HAS_TTS:
        return JSONResponse({"error": "edge-tts 未安装：pip install edge-tts"}, status_code=503)

    # 失败重试三次，每次单独限时：
    # edge-tts 走的是微软的在线服务，握手偶尔会卡十几秒然后断掉（实测同一段文字
    # 2.4s 与 12.8s 都出现过）。以前一次失败就把 503 甩给前端，前端只好退回浏览器
    # 朗读——用户听到的就是「念到一半突然变成机器音」。重新握一次手往往就好了。
    last_err = ""
    async with _TTS_SEM:
        for attempt in range(_TTS_ATTEMPTS):
            try:
                data = await _synth_once(text, voice, rate)
                if data:
                    return Response(
                        content=data,
                        media_type="audio/mpeg",
                        headers={"Cache-Control": "public, max-age=3600"},
                    )
                last_err = "合成结果是空的"
            except asyncio.TimeoutError:
                last_err = f"超过 {_TTS_FIRST_AUDIO:g} 秒没有出声"
            except Exception as exc:
                last_err = f"{type(exc).__name__}: {exc}"
            if attempt < _TTS_ATTEMPTS - 1:
                await asyncio.sleep(_TTS_BACKOFF[attempt])

    # 三次都没成，才让前端退回浏览器朗读
    print(f"[TTS] 合成失败（已试 {_TTS_ATTEMPTS} 次）voice={voice} text={text[:30]}…: {last_err}")
    return JSONResponse({"error": f"合成失败：{last_err}"}, status_code=503)
