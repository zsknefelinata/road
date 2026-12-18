"""语种判定与置信度的回归测试。

为什么要有这两个测试：它们是「粤语到底识别对没对」这件事在代码里的两个出口——
一个决定这段音频会不会被按粤语处理，一个决定界面要不要提示「可能听错了」。
这两处以前都是不成立的：

1. `_score(yue) > _score(zh)` 判语种：SenseVoice 的 zh 轨与 yue 轨逐字相同，
   两个分数相等，`>` 不成立 → 粤语被判成普通话（实测 lang=zh）。
2. `avg_logprob` 写死 -0.3 → 置信度恒等于 0.8，low_conf 恒为 False。
   任何结果都报「置信度 80%」，用户看到错字也不会被提示。

现在两处都改成可复算的判据，所以必须被断言钉住，不能下次又改回拍脑袋。

跑法：  .venv-sv\\Scripts\\python.exe test_asr_logic.py
  或    .venv-sv\\Scripts\\python.exe -m pytest test_asr_logic.py
"""

from __future__ import annotations

import io
import sys

from app import _agreement, _han_count, _levenshtein, decide_cantonese, estimate_confidence

# 实测样本：test-yue.mp3 在 SenseVoice 下两轨逐字相同的那句
YUE_SAME = "呢条路出现坑槽应该点样处理用咩材料修补。"
# 实测样本：test-zh.webm 的普通话转写
ZH_SAME = "路面出现坑槽应该怎么处理，用什么材料修补？"


def _case(name: str, cond: bool, detail: str = "") -> tuple[str, bool, str]:
    return (name, bool(cond), detail)


def run() -> int:
    cases: list[tuple[str, bool, str]] = []

    # ── 编辑距离与一致度 ──
    cases.append(_case("编辑距离：相同串为 0", _levenshtein("坑槽", "坑槽") == 0))
    cases.append(_case("编辑距离：空串等于长度", _levenshtein("", "坑槽") == 2))
    cases.append(_case("编辑距离：一字之差为 1", _levenshtein("坑槽", "坑糟") == 1))
    cases.append(_case("一致度：相同 → 1.0", _agreement("修补", "修补") == 1.0))
    cases.append(_case("一致度：完全不同 → 接近 0", _agreement("坑槽", "甲乙") == 0.0))
    cases.append(_case("一致度：空 → 0", _agreement("", "修补") == 0.0))
    mid = _agreement("用咩材料修补", "用乜材料修补")
    cases.append(_case("一致度：一字之差介于 0.7~0.95", 0.7 < mid < 0.95, f"实际 {mid:.3f}"))

    # ── 语种判定（这次的 bug 本体）──
    # 两轨逐字相同 + 句中有粤语用字 → 必须判成粤语
    cases.append(
        _case(
            "两轨相同的粤语句判成粤语（原 bug：判成普通话）",
            decide_cantonese(YUE_SAME, YUE_SAME) is True,
            f"decide_cantonese={decide_cantonese(YUE_SAME, YUE_SAME)}",
        )
    )
    # 两轨逐字相同 + 全是普通话用字 → 必须判成普通话
    cases.append(
        _case(
            "两轨相同的普通话句不误判成粤语",
            decide_cantonese(ZH_SAME, ZH_SAME) is False,
            f"decide_cantonese={decide_cantonese(ZH_SAME, ZH_SAME)}",
        )
    )
    # 粤语轨分数明显更高（whisper 场景）→ 判粤语
    cases.append(
        _case(
            "whisper 场景：粤语轨更可信时判粤语",
            decide_cantonese("这条路出现坑槽，应该怎样处理", "呢条路出现坑槽，应该点样处理") is True,
        )
    )
    # 普通话轨更高（whisper 把粤语翻成书面语的典型情况）→ 判普通话
    cases.append(
        _case(
            "whisper 场景：普通话轨更可信时不判粤语",
            decide_cantonese("路面出现龟裂，应该用什么材料修补", "路面出现龟裂，应该用什么材料修补。") is False,
        )
    )

    # ── 置信度：不能是常数 ──
    good, good_low = estimate_confidence(YUE_SAME, YUE_SAME, 6.89)
    cases.append(_case("正常句 + 正常语速 → 不提示", good_low is False, f"conf={good:.2f}"))
    cases.append(_case("正常句 → 置信度 ≥ 0.6", good >= 0.6, f"conf={good:.2f}"))

    empty, empty_low = estimate_confidence("", "", 6.0)
    cases.append(_case("空文本 → 0 且提示", empty == 0.0 and empty_low is True))

    short, short_low = estimate_confidence("坑槽。", "", 8.0)
    cases.append(
        _case("8 秒音频只出两个字（漏识别）→ 提示", short_low is True, f"conf={short:.2f}")
    )

    hallu = "这条路上的检测看起来很危险：" + "碳排放因子：" * 3
    h_conf, h_low = estimate_confidence(hallu, "", 6.0)
    cases.append(_case("复读文本 → 提示", h_low is True, f"conf={h_conf:.2f}"))

    # 旧实现里 avg_logprob 恒为 -0.3，于是置信度恒为 0.8；现在必须随输入变化
    a, _ = estimate_confidence(YUE_SAME, "", 6.89, None)
    b, _ = estimate_confidence("坑槽。", "", 6.89, None)
    cases.append(_case("置信度随输入变化（不是写死的 0.8）", abs(a - b) > 0.1, f"{a:.2f} vs {b:.2f}"))
    cases.append(_case("无 logprob 时不返回恒定 0.8", not (a == 0.8 and b == 0.8), f"{a:.2f} / {b:.2f}"))

    # whisper 有真实 logprob 时应参与计算：极低 logprob 要压低置信度
    low_lp, _ = estimate_confidence(YUE_SAME, YUE_SAME, 6.89, -1.4)
    cases.append(_case("真实低 logprob 压低置信度", low_lp < good, f"{low_lp:.2f} < {good:.2f}"))

    # ── 汉字计数 ──
    cases.append(_case("汉字计数只数汉字", _han_count("修补AC-13") == 2))

    # ── 输出 ──
    failed = 0
    for name, ok, detail in cases:
        mark = "ok  " if ok else "FAIL"
        if not ok:
            failed += 1
        print(f"{mark} {name}" + (f"   [{detail}]" if detail and not ok else (f"   [{detail}]" if detail else "")))
    print(f"\n{len(cases) - failed}/{len(cases)} 通过")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run())
