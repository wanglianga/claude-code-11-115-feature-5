/**
 * 排版引擎：断行 → 分页 → 增量排版会话。
 *
 * 确定性承诺：同一份文本 + 同一套就绪字体（同一测量结果）⇒ 同样的行与页。
 * 页码只是布局派生值；位置永远用（稳定段落号, 码点偏移）表达。
 */

import type { BookParagraph, ChapterLayout, LayoutKey, Line, Page } from '../types';
import { segmentGraphemes } from './grapheme';
import type { Measurer } from './measure';

export const HEADING_SCALE = 1.4;

const round2 = (x: number) => Math.round(x * 100) / 100;

export function bodyLineHeight(key: LayoutKey): number {
  return round2(key.fontSize * key.lineHeight);
}
export function headingLineHeight(key: LayoutKey): number {
  return round2(key.fontSize * HEADING_SCALE * key.lineHeight);
}

// ---------------------------------------------------------------- 断行

export interface BreakResult {
  ok: boolean;
  reason: string | null;
  lines: Line[];
}

/**
 * 把一段切成若干行：贪心装填显示字素，绝不拆字素。
 * 字素比行宽还宽 ⇒ 容不下完整字素，返回 ok:false（调用方转连续阅读）。
 */
export function breakParagraph(
  para: BookParagraph,
  key: LayoutKey,
  measurer: Measurer,
): BreakResult {
  const isHeading = para.type === 'heading';
  const lineH = isHeading ? headingLineHeight(key) : bodyLineHeight(key);

  if (para.text.length === 0) {
    // 空段：占一行高的空行
    return {
      ok: true,
      reason: null,
      lines: [
        {
          para: para.n,
          cpStart: 0,
          cpEnd: 0,
          text: '',
          width: 0,
          height: lineH,
          isHeading,
          paraStart: true,
          paraEnd: true,
          empty: true,
        },
      ],
    };
  }

  const clusters = segmentGraphemes(para.text).map((g) => ({
    ...g,
    width: measurer.measure(g.text, isHeading),
  }));

  const lines: Line[] = [];
  let curText = '';
  let curStart = 0;
  let curEnd = 0;
  let curW = 0;
  let has = false;

  const flush = () => {
    if (!has) return;
    lines.push({
      para: para.n,
      cpStart: curStart,
      cpEnd: curEnd,
      text: curText,
      width: curW,
      height: lineH,
      isHeading,
      paraStart: false,
      paraEnd: false,
    });
    has = false;
    curText = '';
    curW = 0;
  };

  for (const c of clusters) {
    if (c.width > key.width) {
      return {
        ok: false,
        reason: `显示字素「${c.text}」宽 ${round2(c.width)}px，超过行宽 ${key.width}px，容不下完整字素`,
        lines: [],
      };
    }
    if (has && curW + c.width > key.width) flush();
    if (!has) {
      curStart = c.cpStart;
      has = true;
    }
    curText += c.text;
    curEnd = c.cpEnd;
    curW += c.width;
  }
  flush();

  if (lines.length > 0) {
    lines[0].paraStart = true;
    lines[lines.length - 1].paraEnd = true;
  }
  return { ok: true, reason: null, lines };
}

// ---------------------------------------------------------------- 分页

export interface PaginateOutcome {
  ok: boolean;
  /** 不可分页的原因（转连续阅读时展示） */
  reason: string | null;
  /** 已闭合的页：边界正式确定 */
  pages: Page[];
  /** 未闭合的当前页：行归属已确定，右边界待定 */
  open: Page | null;
  /** 因等待下一段首行（标题同页规则）而暂停 */
  waiting: boolean;
}

/**
 * 把行序列装进页。规则：
 *  - 行高超过页高 ⇒ 不可分页；
 *  - 标题至少与正文首行同页：标题整段 + 下一段首行装不进一页时，
 *    允许超高标题跨页，但标题末行必须与下一行同页；
 *  - 超高普通段落自然跨页；
 *  - complete=false 时，若下一行尚未排出，停在需要它的位置（waiting）。
 */
export function paginate(lines: Line[], key: LayoutKey, complete: boolean): PaginateOutcome {
  const pageH = key.height;
  const pages: Page[] = [];
  let curStart = 0;
  let used = 0;
  let i = 0;

  const closePage = () => {
    pages.push({ index: pages.length, lineStart: curStart, lineEnd: i });
    curStart = i;
    used = 0;
  };

  const fail = (reason: string): PaginateOutcome => ({
    ok: false,
    reason,
    pages: [],
    open: null,
    waiting: false,
  });

  for (const l of lines) {
    if (l.height > pageH) {
      return fail(`行高 ${l.height}px 超过页高 ${pageH}px，无法分页`);
    }
  }

  while (i < lines.length) {
    const line = lines[i];

    if (line.isHeading && line.paraStart) {
      // 找标题段末行
      let hEnd = i;
      while (!lines[hEnd].paraEnd) hEnd++;
      const next = hEnd + 1 < lines.length ? lines[hEnd + 1] : undefined;

      if (next === undefined && !complete) {
        // 还不知道下一段首行，无法确定本页边界
        break;
      }

      if (next !== undefined) {
        let headH = 0;
        for (let k = i; k <= hEnd; k++) headH += lines[k].height;
        const keepH = headH + next.height;

        if (keepH <= pageH) {
          // 整组保持：当前页放不下就整体推到下一页
          if (used > 0 && used + keepH > pageH) closePage();
          while (i <= hEnd) {
            used += lines[i].height;
            i++;
          }
          continue;
        }

        // 超高标题：允许跨页，但末行必须与下一行同页
        if (lines[hEnd].height + next.height > pageH) {
          return fail('标题末行与正文首行的高度超过一页，无法分页');
        }
        while (i <= hEnd) {
          const l = lines[i];
          const extra = i === hEnd ? next.height : 0;
          if (used > 0 && used + l.height + extra > pageH) closePage();
          used += l.height;
          i++;
        }
        continue;
      }
      // 章末标题（无后续段）：按普通行处理
    }

    if (used > 0 && used + line.height > pageH) closePage();
    used += line.height;
    i++;
  }

  const waiting = i < lines.length;
  if (complete && !waiting && used > 0) closePage();

  const open =
    i > curStart
      ? { index: pages.length, lineStart: curStart, lineEnd: i }
      : null;

  return { ok: true, reason: null, pages, open, waiting };
}

// ---------------------------------------------------------------- 位置映射

/** 在行序列中找锚点所在行；段落尚未排到返回 -1 */
export function findLineForAnchor(lines: Line[], para: number, cp: number): number {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.para !== para) continue;
    if (l.empty) return i;
    if (cp < l.cpEnd) return i;
    if (l.paraEnd) return i; // 锚在段尾
  }
  return -1;
}

/** 行号 → 页号（pages 可含未闭合页）；未入页返回 -1 */
export function pageOfLine(
  out: { pages: Page[]; open?: Page | null },
  lineIdx: number,
): number {
  for (const p of out.pages) {
    if (p.lineStart <= lineIdx && lineIdx < p.lineEnd) return p.index;
  }
  if (out.open && out.open.lineStart <= lineIdx && lineIdx < out.open.lineEnd) {
    return out.open.index;
  }
  return -1;
}

// ---------------------------------------------------------------- 章划分

export interface ChapterInfo {
  index: number;
  title: string;
  /** 本章首段的稳定段落号 */
  startPara: number;
  /** 本章首段在 paragraphs 中的下标 */
  startIdx: number;
  paraCount: number;
}

/** 一级标题划分章；首个标题之前的内容归入“卷首” */
export function buildChapters(paragraphs: BookParagraph[]): ChapterInfo[] {
  const chapters: ChapterInfo[] = [];
  paragraphs.forEach((p, idx) => {
    if (p.type === 'heading' && (p.level ?? 1) <= 1) {
      chapters.push({
        index: chapters.length,
        title: p.text,
        startPara: p.n,
        startIdx: idx,
        paraCount: 0,
      });
    }
  });
  if (chapters.length === 0 || chapters[0].startIdx !== 0) {
    chapters.unshift({
      index: 0,
      title: '卷首',
      startPara: paragraphs[0]?.n ?? 0,
      startIdx: 0,
      paraCount: 0,
    });
  }
  chapters.forEach((c, i) => {
    c.index = i;
    const next = chapters[i + 1];
    c.paraCount = (next ? next.startIdx : paragraphs.length) - c.startIdx;
  });
  return chapters;
}

// ---------------------------------------------------------------- 增量排版会话

export interface SessionOptions {
  /** 本章全部段落 */
  paragraphs: BookParagraph[];
  chapterIndex: number;
  startIdx: number;
  key: LayoutKey;
  measurer: Measurer;
  generation: number;
  /** 返回 true 表示本会话已过期（旧设置），结果不得提交 */
  isStale: () => boolean;
  onUpdate: (session: LayoutSession) => void;
  /** 异步调度器，默认 setTimeout(0)；测试可注入同步执行 */
  schedule?: (fn: () => void) => void;
  /** 每块处理的段数 */
  chunkParas?: number;
  /** 每块的时间预算 ms */
  chunkBudgetMs?: number;
}

/**
 * 从章首开始逐段增量排版。每排完一块就重算分页并回调，
 * 正式页边界随 preparedCount 推进；跳到未排区必须等它推进到目标。
 */
export class LayoutSession {
  readonly chapter: ChapterLayout;
  private cursor = 0;
  private cancelled = false;
  private scheduled = false;

  constructor(private opts: SessionOptions) {
    this.chapter = {
      chapterIndex: opts.chapterIndex,
      startIdx: opts.startIdx,
      paraCount: opts.paragraphs.length,
      lines: [],
      pages: [],
      closedPageCount: 0,
      preparedCount: 0,
      complete: false,
      paginatable: true,
      fallbackReason: null,
      generation: opts.generation,
    };
  }

  get done(): boolean {
    return this.chapter.complete || !this.chapter.paginatable;
  }

  start(): void {
    const schedule = this.opts.schedule ?? ((fn: () => void) => setTimeout(fn, 0));
    this.scheduleAndRun(schedule);
  }

  cancel(): void {
    this.cancelled = true;
  }

  private scheduleAndRun(schedule: (fn: () => void) => void) {
    if (this.scheduled) return;
    this.scheduled = true;
    schedule(() => {
      this.scheduled = false;
      this.step();
      if (!this.done && !this.cancelled && !this.opts.isStale()) {
        this.scheduleAndRun(schedule);
      }
    });
  }

  /** 同步排一块并提交；过期会话直接丢弃（旧设置异步结果不盖新设置） */
  step(): void {
    if (this.cancelled || this.done) return;
    if (this.opts.isStale()) return;

    const { paragraphs, key, measurer } = this.opts;
    const chunkParas = this.opts.chunkParas ?? 24;
    const budget = this.opts.chunkBudgetMs ?? 8;
    const t0 = now();
    let processed = 0;

    while (this.cursor < paragraphs.length && processed < chunkParas && now() - t0 < budget) {
      const para = paragraphs[this.cursor];
      const res = breakParagraph(para, key, measurer);
      if (!res.ok) {
        this.chapter.paginatable = false;
        this.chapter.fallbackReason = res.reason;
        this.chapter.complete = true;
        this.opts.onUpdate(this);
        return;
      }
      this.chapter.lines.push(...res.lines);
      this.cursor++;
      processed++;
    }

    this.chapter.preparedCount = this.cursor;
    this.chapter.complete = this.cursor >= paragraphs.length;

    const out = paginate(this.chapter.lines, key, this.chapter.complete);
    if (!out.ok) {
      this.chapter.paginatable = false;
      this.chapter.fallbackReason = out.reason;
      this.chapter.complete = true;
      this.opts.onUpdate(this);
      return;
    }
    this.chapter.pages = out.open ? [...out.pages, out.open] : out.pages;
    this.chapter.closedPageCount = out.pages.length;
    this.opts.onUpdate(this);
  }

  /** 同步排完整章（测试与“必须等”的场景用） */
  runSync(): void {
    while (!this.done && !this.cancelled && !this.opts.isStale()) this.step();
  }
}

const now = (): number =>
  typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
