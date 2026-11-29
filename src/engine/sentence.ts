/**
 * 句子切分：把段落文本切成句子，输出稳定的段内码点范围 [cpStart, cpEnd)。
 *
 * 不变式：句子连续且无缝覆盖整段 —— 首句从 0 开始，末句到段尾，
 * 第 k+1 句的 cpStart 恒等于第 k 句的 cpEnd。因此清单里每句的
 * （段落号, cpStart, cpEnd, text）可与当前图书逐字比对：
 * 对应文本已无或已变 ⇒ 拒该句（不猜、不挪到邻句）。
 *
 * 规则：
 *  - 句末符：。！？；… 与英文 . ! ? ;；连续句末符合并为一次收尾（……、？！）；
 *  - 句末符后的闭合符号（引号、书名号后半、括号）归属本句；
 *  - 数字之间的小数点（3.14）不算句末；
 *  - 无句末符的段落（如标题）整段为一句；空段没有句子。
 *
 * 注意：scripts/gen-audio.mjs 内嵌同一套规则的 JS 版用于生成清单，
 * 两者一致性由 tests/sentence.test.ts 对示例书逐句比对保证。
 */

export interface SentenceRange {
  /** 段内码点偏移 [cpStart, cpEnd) */
  cpStart: number;
  cpEnd: number;
  /** 该句原文（含句末符与收尾闭合符） */
  text: string;
}

const SENTENCE_END = new Set(['。', '！', '？', '；', '…', '.', '!', '?', ';']);

const CLOSERS = new Set([
  '」',
  '』',
  '”',
  '’',
  '》',
  '〉',
  '〕',
  '】',
  '）',
  ')',
  ']',
  '"',
  "'",
]);

const isAsciiDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

/** 把一段文本切成句子（码点范围连续无缝）。空段返回空数组。 */
export function splitSentences(text: string): SentenceRange[] {
  const chars = [...text]; // 按码点展开（代理对不拆）
  const out: SentenceRange[] = [];
  let start = 0;
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (!SENTENCE_END.has(ch)) {
      i++;
      continue;
    }
    // 数字之间的小数点不是句末
    if (
      ch === '.' &&
      i > 0 &&
      i + 1 < chars.length &&
      isAsciiDigit(chars[i - 1]) &&
      isAsciiDigit(chars[i + 1])
    ) {
      i++;
      continue;
    }
    // 连续句末符合并为一次收尾（……、？！、...。）
    let end = i + 1;
    while (end < chars.length && SENTENCE_END.has(chars[end])) end++;
    // 收尾闭合符归属本句
    while (end < chars.length && CLOSERS.has(chars[end])) end++;
    out.push({ cpStart: start, cpEnd: end, text: chars.slice(start, end).join('') });
    start = end;
    i = end;
  }

  if (start < chars.length) {
    out.push({ cpStart: start, cpEnd: chars.length, text: chars.slice(start).join('') });
  }
  return out;
}
