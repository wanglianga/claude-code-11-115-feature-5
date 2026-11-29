/**
 * 句子切分：稳定码点范围、连续无缝覆盖整段。
 * 另校验：生成清单（scripts/gen-audio.mjs 内嵌 JS 版切分）与
 * 运行时切分器（src/engine/sentence.ts）对示例书逐句一致。
 */
import { describe, expect, it } from 'vitest';
import { splitSentences } from '../src/engine/sentence';
import { codePointLength } from '../src/engine/grapheme';
import bookJson from '../public/books/sample-book.json';
import manifestJson from '../public/audio/demo-shan-hai/manifest.json';

describe('句子切分', () => {
  it('基本句末符切分，码点范围正确', () => {
    const s = splitSentences('甲。乙！丙？');
    expect(s.map((x) => x.text)).toEqual(['甲。', '乙！', '丙？']);
    expect(s[0]).toMatchObject({ cpStart: 0, cpEnd: 2 });
    expect(s[1]).toMatchObject({ cpStart: 2, cpEnd: 4 });
    expect(s[2]).toMatchObject({ cpStart: 4, cpEnd: 6 });
  });

  it('连续句末符合并为一次收尾', () => {
    const s = splitSentences('啊……真的吗？！后来');
    expect(s.map((x) => x.text)).toEqual(['啊……', '真的吗？！', '后来']);
  });

  it('收尾闭合符归属本句', () => {
    const s = splitSentences('他说：“好。”下一句开始。');
    expect(s.map((x) => x.text)).toEqual(['他说：“好。”', '下一句开始。']);
  });

  it('英文句末符与小数点', () => {
    const s = splitSentences('Pi is 3.14 exactly. Really? Yes; done.');
    expect(s.map((x) => x.text)).toEqual([
      'Pi is 3.14 exactly.',
      ' Really?',
      ' Yes;',
      ' done.',
    ]);
  });

  it('无句末符的段落整段为一句；空段没有句子', () => {
    expect(splitSentences('第一章 排版的基本功')).toHaveLength(1);
    expect(splitSentences('')).toHaveLength(0);
  });

  it('代理对与组合字符按码点计', () => {
    const text = '😀好。👨‍👩‍👧‍👦句。';
    const s = splitSentences(text);
    expect(s.map((x) => x.text)).toEqual(['😀好。', '👨‍👩‍👧‍👦句。']);
    expect(s[0]).toMatchObject({ cpStart: 0, cpEnd: 3 });
    expect(s[1].cpEnd).toBe(codePointLength(text));
  });

  it('示例书每段：句子连续无缝覆盖整段', () => {
    for (const p of bookJson.paragraphs) {
      const ss = splitSentences(p.text);
      if (p.text.length === 0) {
        expect(ss).toHaveLength(0);
        continue;
      }
      expect(ss[0].cpStart).toBe(0);
      for (let i = 1; i < ss.length; i++) expect(ss[i].cpStart).toBe(ss[i - 1].cpEnd);
      expect(ss[ss.length - 1].cpEnd).toBe(codePointLength(p.text));
    }
  });

  it('生成清单与运行时切分逐句一致（顺序与原文绑定相同）', () => {
    const expected = bookJson.paragraphs.flatMap((p) =>
      splitSentences(p.text).map((s) => ({ para: p.n, ...s })),
    );
    const got = manifestJson.sentences.map((s) => ({
      para: s.para,
      cpStart: s.cpStart,
      cpEnd: s.cpEnd,
      text: s.text,
    }));
    expect(got).toEqual(expected);
    // 每句 id 与 src 一一对应且为本地 WAV
    for (const s of manifestJson.sentences) {
      expect(s.src).toBe(`audio/demo-shan-hai/${s.id}.wav`);
    }
  });
});
