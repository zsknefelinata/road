# -*- coding: utf-8 -*-
"""按**粤语读音**纠错，替掉「一条错字一条规则」的做法。

为什么换思路（有实测数据撑着）：
  手工同音错字表在调规则用的那 20 句上能把 CER 从 8.8% 压到 0.0%，
  换到没参与调规则的 14 句留出集，8.1% → 8.1%，**一条都没泛化**。
  原因很简单：错法是无穷的。留出集里立刻冒出「即将/唧浆」「肿/纵」「踏/搭」
  「庵/厂」「收/修」这些从没见过的新错，每句都可能有新的。

  但这些错有同一个成因：**粤语读音相同或极近，汉字不同**。
  查证过：唧浆 = 即将（zik1 zoeng1，完全相同）、纵向/肿向（zung3/zung2）、
  搭板/踏板（daap3/daap6）、灌缝/灌凤（fung4/fung6）、微表处/未表处（mei4/mei6）。
  所以不必枚举错字，只要手里有「正确术语的粤语读音」和「候选片段的粤语读音」，
  比读音就能把任意错法收敛到术语上。新错法不需要新规则。

精度怎么保证（宁可漏纠，绝不改坏）：
  1. **只在粤语输入上生效**。带有粤语用字（唔咗咩嘅呢条…）才启用。
     打字的规范普通话永远不经过这一步——249 条金标问题零改动，这是构造保证，
     不是靠阈值调出来的。
  2. 候选片段本身已是术语就不动（精确命中优先于模糊匹配）。
  3. 读音代价超过阈值不动；同长度内取代价最小、术语最长的那个。

用法：
  python phonetic.py eval     # 在留出集/主集报告上算 CER 涨跌 + 金标误伤
  python phonetic.py demo     # 看几个例子
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

try:
    from ToJyutping import get_jyutping

    HAS_JYUTPING = True
except Exception:  # pragma: no cover - 没装就整体降级，不影响识别主流程
    HAS_JYUTPING = False

CACHE = Path(__file__).with_name(".eval_cache")
# 优先读入库的 asr/terms.json；没有再看缓存（老工作区/评测现场）。
# 为什么不只读缓存：.eval_cache 被 gitignore，换机器/解压复现包时它会缺，
# 缺了 phonetic 就静默变成 no-op——所以词表必须跟着代码走。
TERMS_FILES = [Path(__file__).with_name("terms.json"), CACHE / "terms.json"]
TERMS_FILE = TERMS_FILES[0]

# 粤语用字：出现任意一个才算「这段是粤语」，才允许音节纠错介入
CANTONESE_CHARS = set("唔咗咩嘅喺啲佢係冇睇咁乜嘢畀攞揾搵窿氹冧嚟嗰噃啩")
CANTONESE_WORDS = (
    "呢条", "呢个", "呢度", "点样", "点解", "系咪", "係咪", "仲使", "边个", "边度",
    "几多", "几耐", "几时", "几钱", "咁样", "好唔", "使唔使", "要唔要", "得唔得", "有冇",
)

SYLL_RE = re.compile(r"(.)\(([a-z]+)(\d)\)")


def _syllables(text: str) -> list[tuple[str, str]]:
    """取「字 + 去声调粤拼」。返回 [(字, 音节), ...]，非中文位置给空音节。"""
    if not HAS_JYUTPING or not text:
        return [(ch, "") for ch in text]
    raw = get_jyutping(text)
    pairs: list[tuple[str, str]] = []
    pos = 0
    for m in SYLL_RE.finditer(raw):
        # 跳过的字符（标点/英文）补空音节，保证与原文逐字对齐
        while pos < len(text) and text[pos] != m.group(1):
            pairs.append((text[pos], ""))
            pos += 1
        pairs.append((m.group(1), m.group(2)))
        pos += 1
    while pos < len(text):
        pairs.append((text[pos], ""))
        pos += 1
    return pairs


def _fold(s: str) -> str:
    """把粤拼里的长元音折成短元音：aa→a、oo→o、ee→e、uu→u。

    为什么只折这个：粤语的元音长短是对立的（saam 三 / sam 心），但**听错时最常丢的
    恰恰就是这个长短**——实测「凹陷」被听成「凹喊」：陷 ham6 / 喊 haam3，
    除了长短完全一样。折掉长短能把这一类收回来，而声母、韵尾不动，
    就不会把「泛油」（faan）错纠成「法有」（faat）——它俩差的不是长短。
    """
    return s.replace("aa", "a").replace("oo", "o").replace("ee", "e").replace("uu", "u")


def _syll_cost(a: str, b: str) -> int:
    """两个音节的代价：0 同音（忽略声调与元音长短），1 极近，2 不像。

    「极近」的判据是声母相同、韵母只差一个字母（aa/oe、im/in、aau/au 这类），
    粤语口音听错恰恰就错在这种口耳之间的一点点差别上。
    """
    if not a or not b:
        return 2
    if a == b:
        return 0
    a = _fold(a)
    b = _fold(b)
    if a == b:
        return 0
    # 拆声母
    oa, va = _split_syll(a)
    ob, vb = _split_syll(b)
    if oa == ob and va == vb:
        return 0
    if oa == ob:
        # 韵母差一个字母以内算极近
        if abs(len(va) - len(vb)) <= 1 and _lev(va, vb) <= 1:
            return 1
        return 2
    return 2


def _lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def looks_cantonese(text: str) -> bool:
    if any(ch in CANTONESE_CHARS for ch in text):
        return True
    return any(w in text for w in CANTONESE_WORDS)


def _term_index(terms: list[str]) -> dict[int, list[tuple[str, list[str]]]]:
    """按字数分组：只和等长的术语比，长度不同不可能是同一个词的听错。"""
    idx: dict[int, list[tuple[str, list[str]]]] = {}
    for t in terms:
        syn = [s for _, s in _syllables(t)]
        if not syn or any(not s for s in syn):
            continue  # 有查不到读音的字，跳过，不猜
        idx.setdefault(len(t), []).append((t, syn))
    return idx


_ONSETS = ("ng", "gw", "kw", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k",
           "h", "z", "c", "s", "j", "w", "aa", "a", "e", "i", "o", "u")
# 粤语听写里最常混的一类：同韵母、只差送气（车辙 cit3 → 车节 zit3、桥驳 bok3 → 桥膊 bok3
# 不在这一类因为膊/驳同音；这里说的是送气对立：z/c、g/k、b/p、d/t、gw/kw）
_ASPIRATION_PAIRS = (frozenset({"z", "c"}), frozenset({"g", "k"}), frozenset({"b", "p"}),
                     frozenset({"d", "t"}), frozenset({"gw", "kw"}))


def _split_syll(s: str) -> tuple[str, str]:
    for o in _ONSETS:
        if s.startswith(o) and len(s) > len(o):
            return o, s[len(o):]
    return "", s


def _aspirated_pair(a: str, b: str) -> bool:
    """两音节是否「只差送气」：韵母（含长短归一后）完全相同，声母是同一对送气/不送气。"""
    if not a or not b or a == b:
        return False
    oa, va = _split_syll(_fold(a))
    ob, vb = _split_syll(_fold(b))
    if va != vb or oa == ob:
        return False
    return any(oa in pair and ob in pair for pair in _ASPIRATION_PAIRS)


def _budget(n: int) -> int:
    """允许的总代价。

    二字词必须**完全同音**（只容声调差）才敢换：两个字里有一个音节走样，
    就足以把正常词换成另一个正常词了——实测「法有」会被纠成「泛油」
    （法 faat3 / 泛 faan3 只差尾字母，有 jau5 / 油 jau4 只差声调）。
    这种误伤比漏纠难查得多，所以宁可放过「坑槽/香槽」这种近音，让它留给手工表。
    三字词容一个音偏，四字以上容两个——长词有足够的上下文撑着，不容易撞车。
    """
    if n <= 2:
        return 0
    if n == 3:
        return 1
    return 2


def _protected(text: str) -> set[int]:
    """粤语虚词/代词占住的字位，不允许被替换片段跨过去。

    这是「呢条路几时起」那次误伤的解毒药：把「路几」当成「路基」的听错，
    从读音上看完全说得通（lou6 gei2 / lou6 gei1），但它跨进了「几时」这个
    粤语疑问词中间——「几时」是一个整体，谁也不会把它拆开说。
    凡是替换片段压到虚词上，一律不动。
    """
    prot: set[int] = set()
    for i, ch in enumerate(text):
        if ch in CANTONESE_CHARS:
            prot.add(i)
    for w in CANTONESE_WORDS:
        start = 0
        while True:
            j = text.find(w, start)
            if j < 0:
                break
            prot.update(range(j, j + len(w)))
            start = j + 1
    return prot


def snap_terms(
    text: str, terms: list[str] | None = None, gate: bool = True, need_context: bool = False
) -> tuple[str, list[tuple[str, str]]]:
    """把听起来像术语的片段改写成术语。返回 (新文本, [(原片段, 术语), ...])。

    三道门都是为了「不把好句子改坏」，代价是漏纠一部分，这个取舍是对的：
    漏纠只是没帮上忙，误纠是把用户说的话改成了另一个意思。

    门一（gate）：整句得是粤语（有粤语用字或粤语问法）。打字的规范普通话
        永远不经过这一步——金标 249 条零改动是构造保证，不是调阈值调出来的。
    门二（protected）：替换片段不能跨粤语虚词，见 _protected。
    门三（need_context）：可选，要求句子里另有确切术语。默认关——
        开着会把「大收→大修」「路完石→路缘石」这种短句一起挡掉，实测得不偿失。
    """
    if not text or not HAS_JYUTPING:
        return text, []
    if gate and not looks_cantonese(text):
        return text, []
    if terms is None:
        terms = load_terms()
    idx = _term_index(terms)
    term_set = set(terms)
    prot = _protected(text)

    if need_context and sum(1 for t in term_set if t in text) < 1:
        return text, []

    out = list(text)
    changes: list[tuple[str, str]] = []
    i = 0
    while i < len(out):
        hit = None
        # 长词优先：4 字 > 3 字 > 2 字，避免「唧浆」被更短的词抢先
        for n in (4, 3, 2):
            if i + n > len(out):
                continue
            span = "".join(out[i : i + n])
            if not re.fullmatch(r"[\u4e00-\u9fff]+", span):
                continue
            if any(p in prot for p in range(i, i + n)):
                continue  # 压到粤语虚词上，不动
            if span in term_set:
                hit = None
                break  # 已经是术语，这一位不再考虑
            syn = [s for _, s in _syllables(span)]
            if any(not s for s in syn):
                continue
            best = None
            for term, tsyn in idx.get(n, []):
                cost = sum(_syll_cost(a, b) for a, b in zip(syn, tsyn))
                allowed = cost <= _budget(n)
                if not allowed and n == 2:
                    # 二字词放宽一格：只容忍**送气/不送气声母**混淆且韵母完全一致、只有一处差。
                    # 实测来自真人粤语「车节→车辙」「掘圆路→掘完路」。
                    # 「法有→泛油」是韵母差（aat/aan），不在此列，仍然挡住。
                    mism = [(a, b) for a, b in zip(syn, tsyn) if _syll_cost(a, b) != 0]
                    if len(mism) == 1 and _aspirated_pair(*mism[0]):
                        allowed = True
                        cost = 1
                if not allowed:
                    continue
                # 同代价时取「听错的那几个字越少越好」的
                if best is None or cost < best[0]:
                    best = (cost, term)
            if best:
                hit = best[1]
                break
        if hit:
            changes.append(("".join(out[i : i + len(hit)]), hit))
            out[i : i + len(hit)] = list(hit)
            i += len(hit)
        else:
            i += 1
    return "".join(out), changes


_TERMS_CACHE: list[str] | None = None


def load_terms() -> list[str]:
    global _TERMS_CACHE
    if _TERMS_CACHE is None:
        for p in TERMS_FILES:
            try:
                _TERMS_CACHE = json.loads(p.read_text(encoding="utf-8"))["terms"]
                break
            except Exception:
                continue
        if _TERMS_CACHE is None:
            _TERMS_CACHE = []
    return _TERMS_CACHE


# ── 离线评估 ────────────────────────────────────────────────

PUNCT = re.compile(r"[\s，。！？、；：“”‘’（）《》【】…—\-·,.!?;:'\"()\[\]<>/\\|@#$%^&*+=~`]")


def _norm(s: str) -> str:
    return PUNCT.sub("", s or "").lower()


def _cer(ref: str, hyp: str) -> float:
    r, h = _norm(ref), _norm(hyp)
    if not r:
        return 0.0 if not h else 1.0
    prev = list(range(len(h) + 1))
    for i, rc in enumerate(r, 1):
        cur = [i]
        for j, hc in enumerate(h, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (rc != hc)))
        prev = cur
    return prev[-1] / len(r)


def _fix_terms_local(text: str) -> str:
    """复用 ASR 服务那张同音表，保证评估口径与线上一致"""
    from hotwords import fix_terms

    return fix_terms(text)


def main() -> int:
    if not HAS_JYUTPING:
        print("未安装 ToJyutping：pip install ToJyutping")
        return 1
    terms = load_terms()
    if not terms:
        print(f"术语表为空：{TERMS_FILE}\n先在 server 下跑 npx tsx scripts/asr-export-terms.ts")
        return 1
    print(f"术语 {len(terms)} 个\n")

    if len(sys.argv) > 1 and sys.argv[1] == "demo":
        for s in [
            "呢段路即将好犀利底下可能掏空咗点样查",
            "横向裂缝同肿向裂缝嘅处理方法有咩唔同",
            "路面车切有十毫米深纵使唔使闪跑",
            "系咪搭板烂咗",
            "沥青混合料出庵温度",
        ]:
            out, ch = snap_terms(s, terms, gate=False)
            print(f"{s}\n  → {out}   {ch}")
        return 0

    for name in ("report_held.json", "report_v1.json"):
        p = CACHE / name
        if not p.exists():
            continue
        rep = json.loads(p.read_text(encoding="utf-8"))
        print(f"=== {name} ===")
        tot0 = tot1 = tot2 = n = 0
        for mode, rows in rep.items():
            for r in rows:
                base = _fix_terms_local(r["hyp"])
                out, _ = snap_terms(base, terms)
                c0, c1, c2 = _cer(r["ref"], r["hyp"]), _cer(r["ref"], base), _cer(r["ref"], out)
                tot0 += c0
                tot1 += c1
                tot2 += c2
                n += 1
                if c2 < c1:
                    print(f"  {r['id']}  {c1*100:5.1f}% → {c2*100:5.1f}%   {out}")
                elif c2 > c1:
                    print(f"  {r['id']}  变差 {c1*100:.1f}% → {c2*100:.1f}%   {out}")
        print(f"→ CER 原始 {tot0/n*100:.1f}%  同音表 {tot1/n*100:.1f}%  +读音纠错 {tot2/n*100:.1f}%\n")

    # 精度：249 条规范普通话金标问题必须一字不改
    probes = json.loads(TERMS_FILE.read_text(encoding="utf-8"))["probes"]
    changed = []
    for q in probes:
        out, ch = snap_terms(q, terms)
        if out != q:
            changed.append((q, out))
    print(f"金标探针 {len(probes)} 条，被改动 {len(changed)} 条（应为 0）")
    for q, o in changed[:10]:
        print(f"  {q} → {o}")

    # 不加门控时的固有误伤率：这是「如果对所有文本都开」的代价
    hard = [(q, snap_terms(q, terms, gate=False)[0]) for q in probes]
    hard = [(q, o) for q, o in hard if o != q]
    print(f"\n若对普通话文本也启用（不推荐）：{len(hard)}/{len(probes)} 条被改")
    for q, o in hard[:10]:
        print(f"  {q} → {o}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
