import { describe, expect, it } from 'vitest';
import {
  LayoutSession,
  breakParagraph,
  buildChapters,
  findLineForAnchor,
  pageOfLine,
  paginate,
} from '../src/engine/layout';
import { FakeMeasurer } from '../src/engine/measure';
import type { BookParagraph, LayoutKey, Line } from '../src/types';

const key: LayoutKey = {
  fontSize: 10,
  lineHeight: 2, // 正文行高 20，标题行高 28
  fontFamily: 'test',
  width: 40, // 每行 4 个单位宽字素
  height: 50,
  fontsReady: true,
};

const M = new FakeMeasurer(10);
const body = (n: number, text: string): BookParagraph => ({ n, type: 'body', text });
const heading = (n: number, text: string): BookParagraph => ({ n, type: 'heading', level: 1, text });
const E_ACCENT = 'e\u0301'; // 'e' + U+0301

describe('断行', () => {
  it('贪心装填，码点区间正确', () => {
    const r = breakParagraph(body(1, 'abcdefgh'), key, M); // 8 字 × 10px，行宽 40
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => [l.cpStart, l.cpEnd])).toEqual([
      [0, 4],
      [4, 8],
    ]);
    expect(r.lines[0].paraStart).toBe(true);
    expect(r.lines[0].paraEnd).toBe(false);
    expect(r.lines[1].paraEnd).toBe(true);
  });

  it('组合字符在行边界处不被拆开', () => {
    // 4 个普通字符 + 1 个组合字素（e+U+0301）+ 更多字符；
    // 组合字素整体宽 10（组合符零宽），用显式宽度建模
    const m = new FakeMeasurer(10, { [E_ACCENT]: 10 });
    const text = 'abcd' + E_ACCENT + 'fghi';
    const r = breakParagraph(body(1, text), key, m);
    expect(r.ok).toBe(true);
    // 第一行 abcd（40px），é 放不进第一行，整个移到第二行
    expect(r.lines[0].text).toBe('abcd');
    expect(r.lines[1].text).toBe(E_ACCENT + 'fgh');
    expect(r.lines[1].cpStart).toBe(4);
    expect(r.lines[1].cpEnd).toBe(9); // é 占 2 个码点
  });

  it('emoji（代理对）按一个码点参与断行', () => {
    // a b c 😀 d e f：7 个码点 × 10px，行宽 40 ⇒ 第一行 abc😀，第二行 def
    const r = breakParagraph(body(1, 'abc😀def'), key, M);
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => [l.cpStart, l.cpEnd])).toEqual([
      [0, 4],
      [4, 7],
    ]);
    expect(r.lines[0].text).toBe('abc😀');
  });

  it('空段产生一个空行，高度占一行', () => {
    const r = breakParagraph(body(1, ''), key, M);
    expect(r.ok).toBe(true);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].empty).toBe(true);
    expect(r.lines[0].height).toBe(20);
    expect(r.lines[0].cpStart).toBe(0);
    expect(r.lines[0].cpEnd).toBe(0);
  });

  it('字素比行宽窄不下 ⇒ 不可分页（容不下完整字素）', () => {
    const wide = new FakeMeasurer(10, { 界: 50 });
    const r = breakParagraph(body(1, '世界'), key, wide);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('容不下完整字素');
  });

  it('同一文本同一测量 ⇒ 断行结果确定一致', () => {
    const a = breakParagraph(body(1, '确定性测试文本abcdefghi'), key, M);
    const b = breakParagraph(body(1, '确定性测试文本abcdefghi'), key, M);
    expect(a.lines).toEqual(b.lines);
  });
});

describe('分页', () => {
  const L = (partial: Partial<Line> & Pick<Line, 'para' | 'cpStart' | 'cpEnd'>): Line => ({
    text: '',
    width: 0,
    height: 20,
    isHeading: false,
    paraStart: false,
    paraEnd: false,
    ...partial,
  });

  it('按页高装行', () => {
    const lines = [0, 1, 2, 3, 4].map((i) => L({ para: 1, cpStart: i, cpEnd: i + 1 }));
    const out = paginate(lines, key, true); // 页高 50，行高 20 ⇒ 每页 2 行
    expect(out.ok).toBe(true);
    expect(out.pages.map((p) => [p.lineStart, p.lineEnd])).toEqual([
      [0, 2],
      [2, 4],
      [4, 5],
    ]);
  });

  it('标题与正文首行同页：空间不够时标题整组推到下一页', () => {
    const lines: Line[] = [
      L({ para: 1, cpStart: 0, cpEnd: 1, paraStart: true, paraEnd: true }), // 正文 20
      L({ para: 2, cpStart: 0, cpEnd: 1, isHeading: true, height: 28, paraStart: true, paraEnd: true }), // 标题 28
      L({ para: 3, cpStart: 0, cpEnd: 1, paraStart: true, paraEnd: true }), // 正文 20
    ];
    const out = paginate(lines, key, true);
    expect(out.ok).toBe(true);
    // 页1：正文行；页2：标题+正文（28+20=48 ≤ 50）
    expect(out.pages.map((p) => [p.lineStart, p.lineEnd])).toEqual([
      [0, 1],
      [1, 3],
    ]);
  });

  it('超高段落跨页', () => {
    // 一段 5 行，每页 2 行 ⇒ 跨 3 页
    const lines = [0, 1, 2, 3, 4].map((i) =>
      L({ para: 1, cpStart: i * 4, cpEnd: i * 4 + 4, paraStart: i === 0, paraEnd: i === 4 }),
    );
    const out = paginate(lines, key, true);
    expect(out.ok).toBe(true);
    expect(out.pages).toHaveLength(3);
  });

  it('行高超过页高 ⇒ 不可分页', () => {
    const lines = [L({ para: 1, cpStart: 0, cpEnd: 1, height: 60 })];
    const out = paginate(lines, key, true);
    expect(out.ok).toBe(false);
    expect(out.reason).toContain('超过页高');
  });

  it('标题末行 + 正文首行超过一页 ⇒ 不可分页', () => {
    const narrow: LayoutKey = { ...key, height: 40 }; // 28+20=48 > 40
    const lines: Line[] = [
      L({ para: 1, cpStart: 0, cpEnd: 1, isHeading: true, height: 28, paraStart: true, paraEnd: true }),
      L({ para: 2, cpStart: 0, cpEnd: 1, paraStart: true, paraEnd: true }),
    ];
    const out = paginate(lines, narrow, true);
    expect(out.ok).toBe(false);
    expect(out.reason).toContain('标题');
  });

  it('章未排完时标题等待下一段首行（waiting），已装行归属确定', () => {
    const lines: Line[] = [
      L({ para: 1, cpStart: 0, cpEnd: 1, paraStart: true, paraEnd: true }),
      L({ para: 2, cpStart: 0, cpEnd: 1, isHeading: true, height: 28, paraStart: true, paraEnd: true }),
    ];
    const out = paginate(lines, key, false);
    expect(out.ok).toBe(true);
    expect(out.waiting).toBe(true);
    expect(out.pages).toHaveLength(0);
    expect(out.open).toEqual({ index: 0, lineStart: 0, lineEnd: 1 });
  });

  it('章末标题（无后续段）可单独成页', () => {
    const lines: Line[] = [
      L({ para: 1, cpStart: 0, cpEnd: 1, isHeading: true, height: 28, paraStart: true, paraEnd: true }),
    ];
    const out = paginate(lines, key, true);
    expect(out.ok).toBe(true);
    expect(out.pages).toEqual([{ index: 0, lineStart: 0, lineEnd: 1 }]);
  });
});

describe('位置映射', () => {
  it('锚点落在边界码点时归入下一行；段尾归入末行', () => {
    const r = breakParagraph(body(7, 'abcdefgh'), key, M);
    const lines = r.lines;
    expect(findLineForAnchor(lines, 7, 0)).toBe(0);
    expect(findLineForAnchor(lines, 7, 3)).toBe(0);
    expect(findLineForAnchor(lines, 7, 4)).toBe(1); // 行边界 → 下一行
    expect(findLineForAnchor(lines, 7, 8)).toBe(1); // 段尾 → 末行
    expect(findLineForAnchor(lines, 999, 0)).toBe(-1); // 段未排到
  });

  it('空段的锚点命中空行', () => {
    const r = breakParagraph(body(3, ''), key, M);
    expect(findLineForAnchor(r.lines, 3, 0)).toBe(0);
  });

  it('pageOfLine 先查闭合页再查未闭合页', () => {
    const lines = [0, 1, 2].map((i) => ({
      para: 1, cpStart: i, cpEnd: i + 1, text: '', width: 0, height: 20,
      isHeading: false, paraStart: i === 0, paraEnd: i === 2,
    }));
    const out = paginate(lines, key, false);
    expect(pageOfLine(out, 0)).toBe(0);
    expect(pageOfLine(out, 2)).toBe(1);
    expect(pageOfLine(out, 99)).toBe(-1);
  });
});

describe('章划分', () => {
  it('一级标题分章，标题前内容归卷首', () => {
    const paras = [
      body(1, '序'),
      heading(2, '第一章'),
      body(3, 'x'),
      heading(4, '第二章'),
      body(5, 'y'),
    ];
    const ch = buildChapters(paras);
    expect(ch.map((c) => c.title)).toEqual(['卷首', '第一章', '第二章']);
    expect(ch.map((c) => c.paraCount)).toEqual([1, 2, 2]);
    expect(ch[1].startPara).toBe(2);
  });
});

describe('增量排版会话', () => {
  const paras = [
    heading(1, '第一章'),
    body(2, 'aaaaaaaa'),
    body(3, 'bbbbbbbb'),
    body(4, ''),
    body(5, 'cccccccc'),
  ];
  const mkKey = (): LayoutKey => ({ ...key, width: 40, height: 200 });

  it('逐块推进，preparedCount 增长，最终完整', () => {
    const updates: number[] = [];
    const s = new LayoutSession({
      paragraphs: paras,
      chapterIndex: 0,
      startIdx: 0,
      key: mkKey(),
      measurer: M,
      generation: 1,
      isStale: () => false,
      onUpdate: (ses) => updates.push(ses.chapter.preparedCount),
      chunkParas: 2,
      schedule: () => {},
    });
    s.step();
    expect(s.chapter.preparedCount).toBe(2);
    expect(s.chapter.complete).toBe(false);
    s.runSync();
    expect(s.chapter.complete).toBe(true);
    expect(s.chapter.preparedCount).toBe(5);
    expect(updates.length).toBeGreaterThanOrEqual(2);
    // 空段也占行
    const emptyLine = s.chapter.lines.find((l) => l.para === 4);
    expect(emptyLine?.empty).toBe(true);
  });

  it('过期会话（旧设置）提交被丢弃', () => {
    let stale = false;
    const s = new LayoutSession({
      paragraphs: paras,
      chapterIndex: 0,
      startIdx: 0,
      key: mkKey(),
      measurer: M,
      generation: 1,
      isStale: () => stale,
      onUpdate: () => {},
      chunkParas: 2,
      schedule: () => {},
    });
    s.step();
    expect(s.chapter.preparedCount).toBe(2);
    stale = true; // 模拟设置已变更
    s.step();
    expect(s.chapter.preparedCount).toBe(2); // 没有推进
    expect(s.chapter.complete).toBe(false);
  });

  it('极窄窗口：字素比行宽窄 ⇒ 不可分页并给出原因', () => {
    const s = new LayoutSession({
      paragraphs: [body(1, 'abcd')],
      chapterIndex: 0,
      startIdx: 0,
      key: { ...mkKey(), width: 5 }, // 字素宽 10 > 5
      measurer: M,
      generation: 1,
      isStale: () => false,
      onUpdate: () => {},
      schedule: () => {},
    });
    s.runSync();
    expect(s.chapter.paginatable).toBe(false);
    expect(s.chapter.fallbackReason).toContain('容不下完整字素');
  });

  it('页高容不下一行 ⇒ 不可分页', () => {
    const s = new LayoutSession({
      paragraphs: [body(1, 'abcd')],
      chapterIndex: 0,
      startIdx: 0,
      key: { ...mkKey(), height: 10 }, // 行高 20 > 10
      measurer: M,
      generation: 1,
      isStale: () => false,
      onUpdate: () => {},
      schedule: () => {},
    });
    s.runSync();
    expect(s.chapter.paginatable).toBe(false);
    expect(s.chapter.fallbackReason).toContain('超过页高');
  });

  it('锚点所在页可随排版推进定位', () => {
    const s = new LayoutSession({
      paragraphs: paras,
      chapterIndex: 0,
      startIdx: 0,
      key: mkKey(),
      measurer: M,
      generation: 1,
      isStale: () => false,
      onUpdate: () => {},
      chunkParas: 100,
      schedule: () => {},
    });
    s.runSync();
    const li = findLineForAnchor(s.chapter.lines, 5, 3);
    expect(li).toBeGreaterThanOrEqual(0);
    const page = pageOfLine(s.chapter, li);
    expect(page).toBeGreaterThanOrEqual(0);
  });

  it('异步调度逐块推进直至完成', async () => {
    let updates = 0;
    const s = new LayoutSession({
      paragraphs: paras,
      chapterIndex: 0,
      startIdx: 0,
      key: mkKey(),
      measurer: M,
      generation: 1,
      isStale: () => false,
      onUpdate: () => updates++,
      chunkParas: 1, // 每块 1 段，强制多次调度
    });
    s.start(); // 默认 setTimeout 调度
    await new Promise((r) => setTimeout(r, 100));
    expect(s.chapter.complete).toBe(true);
    expect(s.chapter.preparedCount).toBe(5);
    expect(updates).toBeGreaterThanOrEqual(5);
  });

  it('异步会话过期后不再提交（旧设置结果不盖新设置）', async () => {
    const s = new LayoutSession({
      paragraphs: paras,
      chapterIndex: 0,
      startIdx: 0,
      key: mkKey(),
      measurer: M,
      generation: 1,
      isStale: () => true, // 一开始就已过期
      onUpdate: () => {},
      chunkParas: 1,
    });
    s.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(s.chapter.preparedCount).toBe(0);
    expect(s.chapter.complete).toBe(false);
  });
});
