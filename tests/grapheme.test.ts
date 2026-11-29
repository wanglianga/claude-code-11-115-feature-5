import { describe, expect, it } from 'vitest';
import {
  codePointLength,
  excerptAround,
  graphemeAt,
  segmentGraphemes,
  sliceByCp,
} from '../src/engine/grapheme';

// 组合字符一律用转义写法，避免源码文件规范化差异
const E_ACCENT = 'e\u0301'; // 'e' + U+0301：2 个码点、1 个显示字素
const FAMILY = '👨‍👩‍👧‍👦'; // 4 个人形 + 3 个 ZWJ = 7 个码点
const FLAG = '🇨🇳'; // 2 个区域指示符
const KEYCAP = '1️⃣'; // '1' + U+FE0F + U+20E3

describe('字素切分与码点偏移', () => {
  it('组合字符（e + U+0301）是一个字素', () => {
    const s = 'caf' + E_ACCENT;
    expect(codePointLength(s)).toBe(5);
    const segs = segmentGraphemes(s);
    expect(segs.map((x) => x.text)).toEqual(['c', 'a', 'f', E_ACCENT]);
    expect(segs[3].cpStart).toBe(3);
    expect(segs[3].cpEnd).toBe(5); // 组合字素占 2 个码点
  });

  it('ZWJ 表情序列是一个字素', () => {
    const s = 'a' + FAMILY + 'b';
    const segs = segmentGraphemes(s);
    expect(segs.map((x) => x.text)).toEqual(['a', FAMILY, 'b']);
    expect(segs[1].cpStart).toBe(1);
    expect(segs[1].cpEnd).toBe(8); // 7 个码点
    expect(segs[2].cpStart).toBe(8);
  });

  it('代理对（emoji）按一个码点计', () => {
    const s = '😀😁';
    expect(codePointLength(s)).toBe(2);
    expect(s.length).toBe(4); // UTF-16 长度是 4
    const segs = segmentGraphemes(s);
    expect(segs[1].cpStart).toBe(1);
    expect(segs[1].cpEnd).toBe(2);
  });

  it('旗帜（区域指示符对）是一个字素', () => {
    const segs = segmentGraphemes(FLAG + 'x');
    expect(segs[0].text).toBe(FLAG);
    expect(segs[0].cpEnd).toBe(2);
    expect(segs[1].text).toBe('x');
  });

  it('keycap 序列是一个字素', () => {
    const segs = segmentGraphemes(KEYCAP + '!');
    expect(segs[0].text).toBe(KEYCAP);
    expect(segs[1].text).toBe('!');
  });

  it('sliceByCp 按码点截取，不拆代理对', () => {
    const s = '甲😀乙';
    expect(sliceByCp(s, 1, 2)).toBe('😀');
    expect(sliceByCp(s, 0, 3)).toBe(s);
  });

  it('graphemeAt 找到锚点处字素', () => {
    const s = 'ab' + FAMILY + 'c';
    expect(graphemeAt(s, 0)?.text).toBe('a');
    expect(graphemeAt(s, 2)?.text).toBe(FAMILY);
    expect(graphemeAt(s, 9)?.text).toBe('c');
    expect(graphemeAt(s, 99)?.text).toBe('c'); // 超出取末尾
  });

  it('excerptAround 生成书签摘录', () => {
    const s = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸';
    expect(excerptAround(s, 10, 3)).toBe('…八九十甲乙丙…');
    expect(excerptAround(s, 0, 3)).toBe('一二三…');
  });

  it('空字符串返回空数组', () => {
    expect(segmentGraphemes('')).toEqual([]);
    expect(codePointLength('')).toBe(0);
  });
});
