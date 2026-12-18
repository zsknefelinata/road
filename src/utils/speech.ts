/**
 * 朗读前的文字整理：把一条 Markdown 回答切成「按顺序念的片段」，并给每段定音色。
 *
 * 这里都是纯函数（不碰 DOM、不碰 Vue），单独放一个文件是为了能脱离界面直接验证。
 * 两个真实出现过的问题都是靠直接跑这里定位的：
 *   1. 英语回答被中文音色念成拼音腔——整段按「汉字占比」判语种，遇到「先英文、再中文对照」
 *      的混排整段判成中文；
 *   2. 一整段英文不断句——原来只认中文句号，英文句号后面跟空格不认，几百字合成一段。
 */

export interface SpeechPiece {
  /** 要念的文字（已洗掉 Markdown） */
  text: string
  /** 该用的音色名（edge-tts 白名单里的那个） */
  voice: string
}

export const DEFAULT_ZH_VOICE = 'zh-CN-XiaoxiaoNeural'
export const DEFAULT_EN_VOICE = 'en-US-AriaNeural'

/** 连续多少字符同语种，才算「真的是一句话」；太短的多半是 JTG 5142 这种混排 */
const MIN_SCRIPT_RUN = 14

/**
 * 单段上限：一段一次请求。
 *
 * 原来 140 字，但真正的毛病不在这个数——Markdown 的编号列表一项就是一段，
 * 每段 20~40 字就 flush 一次，一条 284 字的回答被切成 7 段、7 次微软握手。
 * 实测其中 3 次握手会卡到 14 秒，而上一段音频只有 6~9 秒，于是「念完一段干等五六秒」。
 * 段少一半，撞上卡顿的机会就少一半；段内变长又让播放时间盖得住合成时间。
 */
const MAX_PIECE_CHARS = 170

/** 首段短一点：点朗读后第一声出来要快，否则像是没反应 */
const FIRST_PIECE_CHARS = 45

/** 段落边界只有攒到这么长才断；短段落连着念，听感反而更顺 */
const SOFT_BREAK_CHARS = 62

type Kind = 'en' | 'zh' | 'n'

const charKind = (ch: string): Kind =>
  /[A-Za-z]/.test(ch) ? 'en' : /[\u4e00-\u9fff]/.test(ch) ? 'zh' : 'n'

/**
 * 念之前先洗一遍 Markdown。
 * 星号、井号、表格竖线念出来全是噪音；文末的「依据：JTG 5142 / 知识库：LEG-446」
 * 是给人看的溯源信息，念出来只会打断听感，直接截掉。
 */
export function cleanForSpeech(raw: string): string {
  let t = raw
  const cut = t.indexOf('\n———')
  if (cut > 0) t = t.slice(0, cut)
  return t
    .replace(/```[\s\S]*?```/g, '（代码块略）')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*[-*>]\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\|/g, '，')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 按句子切段 */
export function splitForSpeech(raw: string): string[] {
  const t = cleanForSpeech(raw)
  if (!t) return []

  // 先按段落归一：像「中文对照」这种短小、不带句读的独立行是标题，
  // 单独送去合成要多等两秒，也不该孤零零念一个词，改成跟下一段读成「中文对照，……」
  const paras: string[] = []
  let carry = ''
  for (const rawLine of t.split(/\n+/)) {
    const para = rawLine.trim()
    if (!para) continue
    if (para.length <= 8 && !/[。！？；.!?;]/.test(para)) {
      // 已经有停顿标点的（「中文对照：」「两种方式，」）不再补逗号，否则会念成「冒号、逗号」
      carry += /[：:，,、]$/.test(para) ? para : `${para}，`
      continue
    }
    paras.push(carry + para)
    carry = ''
  }
  if (carry) paras.push(carry)

  // 再切成句子，并记住哪一句是段末——段末只是「优先在这里断」，不是必须断
  const sents: { text: string; paraEnd: boolean }[] = []
  for (const para of paras) {
    // 中文句号后面不加空格，英文句号后面一般有空格——两套断句都要认。
    // 只认中文标点的话，一整段英文一条也断不开，会变成几百字的一大段，
    // 整段再按「中文」处理，英文就被普通话音色念成了拼音腔。
    const parts = para.split(/(?<=[。！？；;])|(?<=[.!?])(?=\s)/).filter(Boolean)
    parts.forEach((text, i) => sents.push({ text, paraEnd: i === parts.length - 1 }))
  }

  const out: string[] = []
  let buf = ''
  const flush = () => {
    const s = buf.trim()
    if (s) out.push(s)
    buf = ''
  }
  for (const s of sents) {
    if (buf && buf.length + s.text.length > MAX_PIECE_CHARS) flush()
    buf += s.text
    if (buf.length >= MAX_PIECE_CHARS) {
      flush()
      continue
    }
    // 首段不拘段落边界：攒够 FIRST_PIECE_CHARS 就在最近的句号处切开，
    // 不然一整段没有空行的长回答，第一刀要等到 170 字，出声慢得像没反应。
    const need = out.length ? SOFT_BREAK_CHARS : FIRST_PIECE_CHARS
    if ((s.paraEnd || out.length === 0) && buf.length >= need) flush()
  }
  flush()
  return out
}

/**
 * 把一段话按文字切开：英文句子和中文句子分开，各用各的音色。
 *
 * 判据不是「汉字占比」，而是「这里是不是一句真正的英文」：
 * 一个非汉字段里至少有 18 个字母、4 个英文词，才算英文句子。
 * 这样 `JTG 5142`、`AC-13C` 这类混在中文里的编号不会被切成独立片段
 * （切了会念成「依据」一顿、「JTG 5142」一顿，像卡带）。
 */
export function splitByScript(text: string): string[] {
  if (!text.trim()) return []
  const HAN = /[\u4e00-\u9fff]/
  const segs: { start: number; end: number; letters: number; words: number }[] = []
  let i = 0
  while (i < text.length) {
    if (HAN.test(text[i])) {
      i += 1
      continue
    }
    let j = i
    while (j < text.length && !HAN.test(text[j])) j += 1
    const words = text.slice(i, j).match(/[A-Za-z][A-Za-z'\u2019-]*/g) ?? []
    segs.push({ start: i, end: j, letters: words.join('').length, words: words.length })
    i = j
  }
  const isEnSentence = (s: { letters: number; words: number }) => s.letters >= 18 && s.words >= 4
  const enSegs = segs.filter(isEnSentence)
  if (!enSegs.length) return [text.trim()]

  // 切出来的片段可能带着前一拍的逗号（「，Milling and…」），念出来是多余的停顿
  const tidy = (s: string) => s.replace(/^[，、；：,;:\s]+/, '').replace(/[\s]+$/, '').trim()
  const out: string[] = []
  let cursor = 0
  for (const seg of enSegs) {
    const before = tidy(text.slice(cursor, seg.start))
    if (before) out.push(before)
    const body = tidy(text.slice(seg.start, seg.end))
    if (body) out.push(body)
    cursor = seg.end
  }
  const tail = tidy(text.slice(cursor))
  if (tail) out.push(tail)
  return out.filter(Boolean)
}

/** 这一段是不是该用英文音色念 */
export function isEnglishPiece(text: string): boolean {
  let en = 0
  let zh = 0
  for (const ch of text) {
    const k = charKind(ch)
    if (k === 'en') en += 1
    else if (k === 'zh') zh += 1
  }
  return en >= MIN_SCRIPT_RUN && en > zh * 2
}

/**
 * 按内容挑音色：英文片段别拿普通话音色念（那是「用拼音腔念单词」），
 * 反过来英文音色读中文也一样怪，所以两头都要换。用户自己选的音色优先。
 */
export function voiceForText(text: string, preferred: string): string {
  if (isEnglishPiece(text)) return preferred.startsWith('en') ? preferred : DEFAULT_EN_VOICE
  return preferred.startsWith('en') ? DEFAULT_ZH_VOICE : preferred
}

/** 把一条回答排成「按顺序念的片段」：每段自带文字与音色 */
export function planSpeech(raw: string, preferred: string): SpeechPiece[] {
  const plan: SpeechPiece[] = []
  for (const chunk of splitForSpeech(raw)) {
    for (const piece of splitByScript(chunk)) {
      plan.push({ text: piece, voice: voiceForText(piece, preferred) })
    }
  }
  return plan
}
