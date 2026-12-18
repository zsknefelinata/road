"""真人录音评测第二步：自动对上参考句，算字错率。

参考句只有一份（`文档/语音评测录音清单_v1.0.md` 的 zh-01 ~ zh-20）：
粤语那 20 段是同一批句子用粤语讲的，所以参考文本相同，只是读音不同。

两个口径分开报，别混：
  raw   ：识别原文 vs 参考句——粤语段必然偏高（用字不同），只作旁证
  zh    ：经服务端粤语归一化后 vs 参考句——这才是产品实际理解到的内容

用法：
  python score_real.py --norm .eval_cache/real_norm.json
"""

import argparse
import json
import re
from pathlib import Path

from eval_yue import cer, norm

# ── 数字口径：参考句写「100 / 3 公里」，识别输出「一百 / 三公里」，
#    这是书写差异不是听错。两边都折算成阿拉伯数字再比，否则每条含数字的
#    句子都白吃一次假错率（新录音 20、21 就各虚高约 10 个点）。
_CN_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3,
             "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNIT = {"十": 10, "百": 100, "千": 1000}
_CN_RUN = re.compile(r"[零〇一二三四五六七八九十百千两]+")


def _cn_num(tok: str) -> int | None:
    if len(tok) == 1 and tok in _CN_DIGIT:
        return _CN_DIGIT[tok]
    total = cur = last = 0
    for ch in tok:
        if ch in _CN_DIGIT:
            cur = _CN_DIGIT[ch]
        elif ch in _CN_UNIT:
            u = _CN_UNIT[ch]
            total += (cur or 1) * u
            last, cur = u, 0
        else:
            return None
    if cur:
        # 「一百五」是 150 不是 105——口语省略了单位，按上一级的十分之一补
        total += cur * (last // 10) if last >= 100 else cur
    return total


def canon(s: str) -> str:
    """只折算数字写法，其余一字不改。两边同规则，不会替模型美化错字。"""
    def rep(m: re.Match[str]) -> str:
        v = _cn_num(m.group(0))
        return str(v) if v is not None else m.group(0)
    return _CN_RUN.sub(rep, s or "")

REF: list[tuple[str, str]] = [
    ("zh-01", "路面出现龟裂，应该怎么处理？"),
    ("zh-02", "坑槽修补用什么材料？"),
    ("zh-03", "灌缝和不开槽灌缝有什么区别？"),
    ("zh-04", "铣刨重铺适合什么情况？"),
    ("zh-05", "沥青路面压实度要求是多少？"),
    ("zh-06", "路面损坏状况指数 PCI 怎么计算？"),
    ("zh-07", "路面像龟壳一样裂成一块一块的，这是什么病害？"),
    ("zh-08", "路上有个大坑，下雨天积水，车过去很危险"),
    ("zh-09", "路面掉了一层皮，露出了下面的碎石"),
    ("zh-10", "车压过去有两条很深的沟，下雨就积水"),
    ("zh-11", "路面鼓起来一个包，车过去会颠一下"),
    ("zh-12", "冬天过后路面全是细裂纹，是不是冻坏了？"),
    ("zh-13", "井盖比路面高出一截，电动车很危险"),
    ("zh-14", "修完路之后补的那一块颜色不一样，会不会有问题？"),
    ("zh-15", "三公里长、七米宽，铺四厘米 AC-13，需要多少吨沥青？"),
    ("zh-16", "一百平米的坑槽，冷补料大概要多少公斤？"),
    ("zh-17", "这项工程用了五吨柴油，碳排放怎么算？"),
    ("zh-18", "路面平整度合格率要达到多少才算合格？"),
    ("zh-19", "路面出现唧泥现象，有水从裂缝里冒出来，怎么根治？"),
    ("zh-20", "这条路沉陷了，不是简单的沉降，是不是路基出了问题？"),
]

# 已确认的对应关系（按录音内容人工核对过，不靠自动匹配兜底）。
# 文件名里的「粤语N」= 清单第 N 句；10 个哈希名为微信导出，按内容归入 N。
HASH_MAP = {
    "02469da0b415bf9ef610608bee7fffdc.m4a": 10,
    "e8ad26289c0985ef6b189b0a32a76631.m4a": 11,
    "18c8a4ac6777a2513ce57da14e0546db.m4a": 13,
    "4db8680a81ae1f2bae593e71aff6ee55.m4a": 14,
    "d8c0c3ef5c399020dee8d107dcce4491.m4a": 15,
    "681c8aa40f42349989f5369866e75c2a.m4a": 16,
    "56ea68f1e9f6ef42464e59d401ddc1f6.m4a": 17,
    "8d629c139c92399788dc08d28581a344.m4a": 18,
    "ace23e452c308bd05859b2ef03e9c362.m4a": 19,
    "bf7926972bb63042453a995e1a0c8b62.m4a": 20,
}


def ref_no(row: dict) -> int | None:
    f = row["file"]
    if f in HASH_MAP:
        return HASH_MAP[f]
    if f.startswith("新录音"):
        try:
            return int(f.replace("新录音", "").replace(".m4a", "").strip()) - 5
        except ValueError:
            return None
    if f.startswith("粤语"):
        digits = ""
        for ch in f[2:]:
            if ch.isdigit():
                digits += ch
            else:
                break
        return int(digits) if digits else None
    return None


# 录音人自己念的句子（文件名里就写着），与清单措辞不同。
# 不认这个就等于拿「路面出现龟裂，应该怎么处理」去罚「路上有很多裂纹 应该怎么修补」，
# 罚的是措辞差异，不是识别错误。
NAMED_REF = {
    "粤语1（路上有有很多裂纹 应该怎么修补）(1).m4a": "路上有很多裂纹，应该怎么修补？",
    "粤语2（洞用什么材料修补）(1).m4a": "洞用什么材料修补？",
    "粤语3（灌缝和不开槽灌缝有什么区别）(1).m4a": "灌缝和不开槽灌缝有什么区别？",
    "粤语4（）铣刨重铺适合什么情况）(1).m4a": "铣刨重铺适合什么情况？",
    "粤语5（沥青路面压实度要求是多少？）(1).m4a": "沥青路面压实度要求是多少？",
    "粤语6（路面损坏状态指数pci怎么计算）.m4a": "路面损坏状况指数 PCI 怎么计算？",
    "粤语7（路面像龟壳一样裂成一块一块的 这是什么病害）.m4a": "路面像龟壳一样裂成一块一块的，这是什么病害？",
    "粤语8（路上有个大坑，下雨天积水，车过去很危险）.m4a": "路上有个大坑，下雨天积水，车过去很危险",
    "粤语9（路面掉了一层皮 露出了下面的碎石）.m4a": "路面掉了一层皮，露出了下面的碎石",
    # 文件名写「路面鼓起来一个包」，实际录的是「冬天过后细裂纹」——按内容归 zh-12
    "粤语12 ：路面鼓起来一个包，车过去会颠一下.m4a": None,
}


def group_of(row: dict) -> str:
    return "普通话" if row["file"].startswith("新录音") else "粤语"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--norm", default=".eval_cache/real_norm.json")
    args = ap.parse_args()
    rows = json.loads(Path(args.norm).read_text(encoding="utf-8"))

    print(f"{'文件':<46}{'对应':<8}{'语言':<7}{'raw CER':>9}{'内容 CER':>10}  识别文本")
    print("-" * 132)
    agg: dict[str, list[tuple[float, float]]] = {"普通话": [], "粤语": []}
    bad: list[tuple[float, int, str, str, str]] = []
    for r in rows:
        n = ref_no(r)
        if n is None or not (1 <= n <= len(REF)):
            print(f"{r['file'][:44]:<46}{'?':<8}{'?':<7}{'—':>9}{'—':>10}  {r.get('text','')}")
            continue
        rid, ref = REF[n - 1]
        # 自己写句子的那几段，用文件名里的原句当参考；清单只作兜底
        named = NAMED_REF.get(r["file"])
        if named:
            rid, ref = f"{rid}*", named
        raw = cer(canon(ref), canon(r.get("text", "")))
        zh = cer(canon(ref), canon(r.get("zh") or r.get("text", "")))
        g = group_of(r)
        agg[g].append((raw, zh))
        name = r["file"][:44]
        print(f"{name:<46}{rid:<8}{g:<7}{raw:>9.1%}{zh:>10.1%}  {r.get('text','')}")
        if zh > 0.10:
            bad.append((zh, rid, r["file"], ref, r.get("zh", "")))

    print("-" * 132)
    for g, vals in agg.items():
        if not vals:
            continue
        mr = sum(v[0] for v in vals) / len(vals)
        mz = sum(v[1] for v in vals) / len(vals)
        perfect = sum(1 for v in vals if v[1] == 0)
        print(f"{g}：{len(vals)} 段，raw CER {mr:.1%}，内容 CER {mz:.1%}，完全正确 {perfect}/{len(vals)}")

    if bad:
        print("\n=== 内容 CER > 10% 的段落（按严重度）===")
        for zh, rid, f, ref, got in sorted(bad, reverse=True):
            print(f"{zh:>6.1%}  {rid}  {f[:40]}")
            print(f"        参考: {ref}")
            print(f"        得到: {got}")


if __name__ == "__main__":
    main()
