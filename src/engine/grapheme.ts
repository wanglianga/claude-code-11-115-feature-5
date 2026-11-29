/**
 * 显示字素切分：断行的最小单位。
 * 使用 Intl.Segmenter(grapheme)，组合字符（如 e+U+0301）、ZWJ 表情、
 * 旗帜、keycap 等都不会被拆开。索引一律换算成 Unicode 码点偏移。
 */

export interface GraphemeSeg {
  text: string;
  cpStart: number;
  cpEnd: number;
}

let segmenter: Intl.Segmenter | null | undefined;

function getSegmenter(): Intl.Segmenter | null {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;
  }
  return segmenter;
}

/** 字符串的码点总数 */
export function codePointLength(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** UTF-16 下标 → 码点下标 的换算表（长度 = text.length + 1） */
function utf16ToCpTable(text: string): number[] {
  // table[u] = UTF-16 下标 u 处的码点下标；代理对中间位置映射到该码点起始
  const table: number[] = new Array(text.length + 1);
  let u = 0;
  let c = 0;
  table[0] = 0;
  while (u < text.length) {
    const code = text.codePointAt(u)!;
    const w = code > 0xffff ? 2 : 1;
    if (w === 2) table[u + 1] = c;
    u += w;
    c += 1;
    table[u] = c;
  }
  return table;
}

/** 把文本切成显示字素，下标为码点偏移 */
export function segmentGraphemes(text: string): GraphemeSeg[] {
  if (text.length === 0) return [];
  const seg = getSegmenter();
  const table = utf16ToCpTable(text);
  const out: GraphemeSeg[] = [];
  if (seg) {
    for (const part of seg.segment(text)) {
      const startU16 = part.index;
      const endU16 = startU16 + part.segment.length;
      out.push({
        text: part.segment,
        cpStart: table[startU16],
        cpEnd: table[endU16],
      });
    }
  } else {
    // 无 Intl.Segmenter 的兜底：每个码点一个字素（仍不拆代理对）
    let cp = 0;
    for (const ch of text) {
      out.push({ text: ch, cpStart: cp, cpEnd: cp + 1 });
      cp++;
    }
  }
  return out;
}

/** 按码点区间取子串 */
export function sliceByCp(text: string, cpStart: number, cpEnd: number): string {
  let out = '';
  let i = 0;
  for (const ch of text) {
    if (i >= cpEnd) break;
    if (i >= cpStart) out += ch;
    i++;
  }
  return out;
}

/** 取某码点偏移处的那个字素（用于高亮“同一文字”） */
export function graphemeAt(text: string, cp: number): GraphemeSeg | null {
  const segs = segmentGraphemes(text);
  if (segs.length === 0) return null;
  const c = Math.min(cp, codePointLength(text));
  for (const s of segs) {
    if (s.cpStart <= c && c < s.cpEnd) return s;
  }
  return segs[segs.length - 1];
}

/** 位置附近的原文摘录（书签用） */
export function excerptAround(text: string, cp: number, radius = 12): string {
  const total = codePointLength(text);
  const from = Math.max(0, Math.min(cp, total) - radius);
  const to = Math.min(total, Math.min(cp, total) + radius);
  const body = sliceByCp(text, from, to);
  return (from > 0 ? '…' : '') + body + (to < total ? '…' : '');
}
