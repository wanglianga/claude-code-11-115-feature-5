/**
 * 图书 JSON 校验与索引：稳定段落号 → 下标，章划分。
 */

import type { BookJson, BookParagraph } from '../types';
import { buildChapters, type ChapterInfo } from './layout';

export interface BookModel {
  book: BookJson;
  /** 稳定段落号 → paragraphs 下标 */
  paraIdx: Map<number, number>;
  chapters: ChapterInfo[];
  /** 段落号 → 章下标 */
  chapterOfPara: Map<number, number>;
}

export function validateBookJson(raw: unknown): BookJson {
  if (typeof raw !== 'object' || raw === null) throw new Error('图书 JSON 不是对象');
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id) throw new Error('缺少图书 id');
  if (typeof o.title !== 'string' || !o.title) throw new Error('缺少书名 title');
  if (typeof o.edition !== 'string' || !o.edition) throw new Error('缺少版本 edition');
  if (!Array.isArray(o.paragraphs) || o.paragraphs.length === 0) {
    throw new Error('paragraphs 必须是非空数组');
  }
  const seen = new Set<number>();
  const paragraphs: BookParagraph[] = (o.paragraphs as unknown[]).map((p, i) => {
    if (typeof p !== 'object' || p === null) throw new Error(`第 ${i} 段不是对象`);
    const q = p as Record<string, unknown>;
    if (typeof q.n !== 'number' || !Number.isInteger(q.n)) throw new Error(`第 ${i} 段缺少整数段落号 n`);
    if (seen.has(q.n)) throw new Error(`段落号 ${q.n} 重复，段落号必须稳定且唯一`);
    seen.add(q.n);
    if (q.type !== 'heading' && q.type !== 'body') throw new Error(`第 ${i} 段 type 必须是 heading 或 body`);
    if (typeof q.text !== 'string') throw new Error(`第 ${i} 段缺少 text`);
    const level = q.level === undefined ? undefined : Number(q.level);
    if (level !== undefined && (!Number.isInteger(level) || level < 1)) throw new Error(`第 ${i} 段 level 必须是正整数`);
    return { n: q.n, type: q.type, level, text: q.text };
  });
  if (!Array.isArray(o.toc)) throw new Error('toc 必须是数组');
  const toc = (o.toc as unknown[]).map((t, i) => {
    if (typeof t !== 'object' || t === null) throw new Error(`目录第 ${i} 项不是对象`);
    const q = t as Record<string, unknown>;
    if (typeof q.title !== 'string') throw new Error(`目录第 ${i} 项缺少 title`);
    if (typeof q.para !== 'number' || !seen.has(q.para)) {
      throw new Error(`目录第 ${i} 项指向的段落号 ${String(q.para)} 不存在`);
    }
    return { title: q.title, para: q.para };
  });
  return { id: o.id, title: o.title, edition: o.edition, paragraphs, toc };
}

export function buildBookModel(book: BookJson): BookModel {
  const paraIdx = new Map<number, number>();
  book.paragraphs.forEach((p, i) => paraIdx.set(p.n, i));
  const chapters = buildChapters(book.paragraphs);
  const chapterOfPara = new Map<number, number>();
  for (const c of chapters) {
    for (let k = 0; k < c.paraCount; k++) {
      chapterOfPara.set(book.paragraphs[c.startIdx + k].n, c.index);
    }
  }
  return { book, paraIdx, chapters, chapterOfPara };
}
