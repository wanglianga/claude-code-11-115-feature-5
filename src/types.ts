/**
 * 全局类型定义：图书 JSON 格式、阅读位置、书签、排版产物。
 *
 * 位置模型：稳定段落号 para + 段内 Unicode 码点偏移 cp。
 * 页码只是当前布局下的派生值，绝不入库。
 */

/** 图书 JSON 中的一段。n 为跨版本稳定的段落号。 */
export interface BookParagraph {
  n: number;
  type: 'heading' | 'body';
  /** 仅标题段使用，1 表示章级标题 */
  level?: number;
  text: string;
}

export interface TocEntry {
  title: string;
  /** 指向的稳定段落号 */
  para: number;
}

export interface BookJson {
  id: string;
  title: string;
  /** 版本标识：替换图书时按版保留旧书签 */
  edition: string;
  paragraphs: BookParagraph[];
  toc: TocEntry[];
}

/** 阅读位置 / 书签锚点 */
export interface Anchor {
  /** 稳定段落号 */
  para: number;
  /** 段内 Unicode 码点偏移（0..该段码点总数） */
  cp: number;
}

export interface Position extends Anchor {
  bookId: string;
  updatedAt: number;
}

export interface Bookmark extends Anchor {
  id: string;
  bookId: string;
  /** 创建书签时的图书版本；换版后旧书签保留 */
  edition: string;
  /** 位置附近原文摘录，便于辨认 */
  excerpt: string;
  createdAt: number;
}

export interface ReaderSettings {
  id: 'global';
  fontSize: number;
  /** 行距倍数 */
  lineHeight: number;
  fontFamily: string;
}

/** 排版参数：任一变化都会使旧布局失效（版本号递增） */
export interface LayoutKey {
  fontSize: number;
  lineHeight: number;
  fontFamily: string;
  /** 内容区宽度 px */
  width: number;
  /** 内容区高度 px（一页可用高度） */
  height: number;
  /** 字体与测量条件是否就绪；未就绪的布局不算“当前版” */
  fontsReady: boolean;
}

/** 一个显示字素（grapheme cluster）：断行的最小单位，绝不拆开 */
export interface Cluster {
  text: string;
  /** 段内码点偏移 [cpStart, cpEnd) */
  cpStart: number;
  cpEnd: number;
  width: number;
}

/** 排版产物：一行 */
export interface Line {
  /** 稳定段落号 */
  para: number;
  cpStart: number;
  cpEnd: number;
  text: string;
  width: number;
  height: number;
  isHeading: boolean;
  /** 该段的第一行 / 最后一行 */
  paraStart: boolean;
  paraEnd: boolean;
  /** 空段占位行 */
  empty?: boolean;
}

/** 排版产物：一页（行号区间，闭开） */
export interface Page {
  /** 章内页码，从 0 开始 */
  index: number;
  lineStart: number;
  lineEnd: number;
}

export type PaginateResult =
  | { ok: true; pages: Page[] }
  | { ok: false; reason: string };

/** 一章的排版状态（增量推进） */
export interface ChapterLayout {
  chapterIndex: number;
  /** 本章第一段在 paragraphs 中的下标 */
  startIdx: number;
  /** 本章段落数 */
  paraCount: number;
  lines: Line[];
  /** 含未闭合当前页；最后一页在 complete=false 时右边界待定 */
  pages: Page[];
  /** 边界已正式确定的页数（闭合页数） */
  closedPageCount: number;
  /** 已从章首连续排完的段数（正式页边界只覆盖这部分） */
  preparedCount: number;
  complete: boolean;
  /** 不可分页时给出原因并转连续阅读 */
  paginatable: boolean;
  fallbackReason: string | null;
  /** 排版会话版本；不等于当前版本的结果一律丢弃 */
  generation: number;
}
