# -*- coding: utf-8 -*-
"""粤语读音纠错的回归测试。

为什么要有这三组断言：
  这层纠错是**猜**——它在猜「用户说的其实是哪个术语」。猜对的收益是听得懂，
  猜错的代价是把用户的话改成另一个意思，而后者用户根本不会察觉（他不会想到
  输入框里的字被系统改过）。所以每次改动都要同时证明两件事：
  该纠的纠得回、不该动的一个字都不许动。

跑法：  .venv-sv\\Scripts\\python.exe test_phonetic.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from phonetic import HAS_JYUTPING, load_terms, looks_cantonese, snap_terms, _cer

FAILS: list[str] = []
PASS = 0


def check(cond: bool, msg: str) -> None:
    global PASS
    if cond:
        PASS += 1
    else:
        FAILS.append(msg)


if not HAS_JYUTPING:
    print("跳过：未安装 ToJyutping（pip install ToJyutping）。这不算失败，" 
          "线上此时会自动降级成不做读音纠错。")
    sys.exit(0)

terms = load_terms()
if not terms:
    print("跳过：术语表为空，先在 server 下跑 npx tsx scripts/asr-export-terms.ts")
    sys.exit(0)


# ── 一、该纠的必须纠回来 ────────────────────────────────
# 每条都来自 2026-12-14 的粤语 TTS 评测，括号里是实测被听成的样子。
SHOULD_SNAP: list[tuple[str, str, str]] = [
    ("呢段路即将好犀利底下可能掏空咗点样查", "唧浆", "即将（zik1 zoeng1 完全同音）"),
    ("横向裂缝同肿向裂缝嘅处理方法", "纵向裂缝", "肿向（zung2 / zung3 差声调）"),
    ("路面车切有十毫米深", "车辙", "车切（cit3 同音）"),
    ("灌凤胶同普通沥青有咩分别", "灌缝", "灌凤（fung6 / fung4 差声调）"),
    ("点茶井周边凹喊车过好镇", "凹陷", "凹喊（ham6 / haam3 只差元音长短）"),
    ("路完石撞烂咗换一段", "路缘石", "路完石（jyun4 同音）"),
    ("翻油咁严重可唔可以直接洗碎石", "泛油", "翻油（faan1 / faan3 差声调）"),
    ("呢条桥头跳车系咪踏板烂咗", "搭板", "踏板（daap6 / daap3 差声调）"),
    # 2026-12-15 地道粤语实录（20 段真人视频）暴露的两类：送气声母混淆、术语表缺词
    ("路面车节有十毫米深需唔需要先做铣刨", "车辙", "车节（cit3 → zit3 只差送气）"),
    ("乔膊位好跳车经过成日咚一声", "桥驳位", "乔膊位（kiu4 bok3 wai6 完全相同）"),
]

# 读音纠不了的，必须老实留给手工同音表——写在这里是为了防止有人为了「过测试」
# 把阈值放宽：碾=zin2（不是 nin5）、适=kut3，跟年、集差得远，放宽阈值就会误伤一片。
HANDLED_BY_TABLE: list[tuple[str, str]] = [
    ("系咪要重新年压", "碾压"),
    ("微表处集合用喺边种路面", "适合"),
    # 2026-12-15 地道粤语实录：这两处读音差得远/词不在术语表，归手工表
    ("掘圆路复原得咁差", "掘完路"),
    ("渠盖凸起左两寸", "凸起咗"),
]

for text, want, why in SHOULD_SNAP:
    out, changes = snap_terms(text, terms, gate=False)
    check(want in out, f"应纠未纠：{text} → {out}（缺「{want}」，{why}）")

# 这几个读音差得远，读音层纠不动，必须由 hotwords.FIX_TERMS 兜住
from hotwords import fix_terms

for text, want in HANDLED_BY_TABLE:
    check(want in fix_terms(text), f"同音表没兜住：{text} → {fix_terms(text)}（缺「{want}」）")
    check(
        snap_terms(text, terms, gate=False)[0] == text,
        f"读音层不该动它（留给同音表）：{text}",
    )

# 精确术语优先：已经是术语的片段不许被「纠」成别的词
out, _ = snap_terms("呢段路唧浆好犀利", terms, gate=False)
check("唧浆" in out, f"已正确的术语被改动：{out}")

# ── 二、不该动的一个字都不许动 ──────────────────────────
# 「呢条路几时起」＝这条路什么时候建的。「路几」和「路基」读音一样，
# 但「几时」是粤语疑问词，不许被拆开。
SHOULD_KEEP: list[str] = [
    "想问下呢条路几时起",
    "呢条路几耐先整好",
    "呢段路几多钱一平方",
    "路面平整度要有几多",
    "呢个位嘅石屎烂晒",
    "法有咩问题",
]

for text in SHOULD_KEEP:
    out, changes = snap_terms(text, terms, gate=False)
    check(out == text, f"被误改：{text} → {out}  {changes}")

# ── 三、门控：非粤语文本一律不得进入 ────────────────────
check(not looks_cantonese("路面坑槽怎么修补"), "规范普通话被判成粤语")
check(looks_cantonese("呢条路点样整"), "粤语句子没被识别")
for q in ["路面坑槽怎么修补", "沥青混合料配合比怎么设计", "PCI 怎么算", "灌缝胶怎么加热"]:
    out, _ = snap_terms(q, terms)
    check(out == q, f"门控失效，普通话被改：{q} → {out}")

# 术语表本身必须是干净的纯中文词：混进泛词就会乱剥正常句子
for t in terms:
    if not (2 <= len(t) <= 5):
        check(False, f"术语长度不合理：{t}")

# ── 四、金标探针（如已导出）：249 条规范问法必须零改动 ──
probe_file = Path(__file__).with_name(".eval_cache") / "terms.json"
if probe_file.exists():
    probes = json.loads(probe_file.read_text(encoding="utf-8")).get("probes", [])
    bad = [q for q in probes if snap_terms(q, terms)[0] != q]
    check(not bad, f"金标 {len(probes)} 条里有 {len(bad)} 条被改：{bad[:3]}")

# ── 五、CER 计算本身要可信（口径错了会得出反向结论）──────
# 「呢条路点样整」6 字 vs「呢条路怎么修」6 字，末三字全不同 → 3/6
check(abs(_cer("呢条路点样整", "呢条路怎么修") - 0.5) < 1e-6, "CER 计算与预期不符")
check(_cer("坑槽修补", "坑槽修补") == 0, "完全相同的串 CER 应为 0")
# 粤语翻成普通话之后再跟粤语原文比，CER 会到 1.09（分母是原文长度）——
# 这就是当初量错口径、把 8.9% 看成 26.3% 的原因，钉一条断言免得再犯
check(_cer("呢度啲石屎烂晒点样处理", "这里些混凝土全破损了怎么") > 1.0, "口径检验失效")

print(f"通过 {PASS} 项")
if FAILS:
    print(f"失败 {len(FAILS)} 项：")
    for f in FAILS:
        print("  -", f)
    sys.exit(1)
print("全部通过")
