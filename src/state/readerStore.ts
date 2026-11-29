/**
 * 阅读器核心状态：图书、位置锚点、排版会话、书签、设置。
 *
 * 关键不变式：
 *  - 位置永远是（稳定段落号, 码点偏移）；页码只是当前布局的派生值；
 *  - 排版参数（字号/行距/字体/视口/字体就绪）任一变化 ⇒ generation+1，
 *    旧会话的异步结果一律丢弃，不覆盖新设置；
 *  - 正式页边界只在“从章首排到目标”后确定；未排到就显示“排版中”，
 *    绝不冒称估计页数已确定。
 */

import type {
  Anchor,
  BookJson,
  Bookmark,
  ChapterLayout,
  LayoutKey,
  ReaderSettings,
} from '../types';
import { buildBookModel, validateBookJson, type BookModel } from '../engine/book';
import { CanvasMeasurer, type Measurer } from '../engine/measure';
import { LayoutSession, findLineForAnchor, pageOfLine } from '../engine/layout';
import { codePointLength, excerptAround } from '../engine/grapheme';
import * as db from '../db/database';

export interface Notice {
  id: number;
  text: string;
  kind: 'info' | 'warn';
}

export interface Highlight {
  para: number;
  cp: number;
  /** 每次设置递增，UI 用它重新触发高亮动画 */
  seq: number;
}

type PendingNav =
  | { kind: 'page'; chapter: number; page: number }
  | { kind: 'chapterEnd'; chapter: number };

export interface ReaderState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  book: BookJson | null;
  settings: ReaderSettings;
  fontsReady: boolean;
  /** 当前位置锚点 */
  position: Anchor;
  /** 当前章布局快照（可能为 null：视口未就绪） */
  chapter: ChapterLayout | null;
  /** 当前章下标 */
  chapterIndex: number;
  /** 锚点所在页（章内）；-1 = 尚未确定 */
  currentPage: number;
  /** 目标页尚未排出（正在等待增量排版） */
  preparing: boolean;
  /** 当前章不可分页 ⇒ 连续阅读 */
  fallbackReason: string | null;
  /** 用户手动选择连续阅读 */
  forceContinuous: boolean;
  bookmarks: Bookmark[];
  /** 库中所有图书的元信息（切换图书用） */
  booksMeta: Array<{ id: string; title: string; edition: string }>;
  notices: Notice[];
  highlight: Highlight | null;
  inspectMode: boolean;
  layoutGeneration: number;
  /** 全书进度 0..1（按段落位置，与布局无关） */
  progress: number;
}


export class ReaderStore {
  private listeners = new Set<() => void>();
  private model: BookModel | null = null;
  private sessions = new Map<number, LayoutSession>();
  private generation = 0;
  private viewport = { width: 0, height: 0 };
  private pendingNav: PendingNav | null = null;
  private savePosTimer: ReturnType<typeof setTimeout> | null = null;
  private saveSettingsTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeSeq = 0;
  private highlightSeq = 0;
  private bookmarkSeq = 0;
  /** 测量器工厂：浏览器用 Canvas，测试可注入假测量器 */
  measurerFactory: (key: LayoutKey) => Measurer = (key) =>
    new CanvasMeasurer(key.fontSize, key.fontFamily);

  state: ReaderState = {
    status: 'loading',
    error: null,
    book: null,
    settings: db.DEFAULT_SETTINGS,
    fontsReady: false,
    position: { para: 0, cp: 0 },
    chapter: null,
    chapterIndex: 0,
    currentPage: -1,
    preparing: false,
    fallbackReason: null,
    forceContinuous: false,
    bookmarks: [],
    booksMeta: [],
    notices: [],
    highlight: null,
    inspectMode: false,
    layoutGeneration: 0,
    progress: 0,
  };

  // ---------------------------------------------------------- React 集成

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): ReaderState => this.state;

  private commit() {
    this.state = { ...this.state };
    this.listeners.forEach((fn) => fn());
  }

  // ---------------------------------------------------------- 初始化

  async init(): Promise<void> {
    try {
      const settings = await db.getSettings();
      if (settings) this.state.settings = settings;

      let books = await db.listBooks();
      if (books.length === 0) {
        // 首次运行：载入随项目提供的示例图书 JSON
        const res = await fetch('/books/sample-book.json');
        const sample = validateBookJson(await res.json());
        await db.saveBook(sample);
        books = [sample];
      }

      const lastId = localStorage.getItem('ebook-reader:lastBook');
      const target = books.find((b) => b.id === lastId) ?? books[0];
      await this.openBook(target.id);

      // 字体与测量条件就绪后，布局才算“当前版”：就绪时作废旧布局重排
      if (typeof document !== 'undefined' && document.fonts) {
        document.fonts.ready.then(() => {
          if (!this.state.fontsReady) {
            this.state.fontsReady = true;
            this.invalidateLayout();
          }
        });
        document.fonts.addEventListener('loadingdone', () => {
          if (!this.state.fontsReady) {
            this.state.fontsReady = true;
            this.invalidateLayout();
          }
        });
      } else {
        this.state.fontsReady = true;
      }
      this.commit();
    } catch (e) {
      this.state.status = 'error';
      this.state.error = e instanceof Error ? e.message : String(e);
      this.commit();
    }
  }

  async openBook(bookId: string): Promise<void> {
    const book = await db.getBook(bookId);
    if (!book) {
      this.notify(`图书 ${bookId} 不存在`, 'warn');
      return;
    }
    this.model = buildBookModel(book);
    this.state.book = book;
    this.state.bookmarks = await db.listBookmarks(bookId);
    localStorage.setItem('ebook-reader:lastBook', bookId);

    // 恢复上次位置；段落缺失则如实说明并回到开头
    const saved = await db.getPosition(bookId);
    let anchor: Anchor = { para: book.paragraphs[0].n, cp: 0 };
    if (saved) {
      if (this.model.paraIdx.has(saved.para)) {
        anchor = { para: saved.para, cp: saved.cp };
      } else {
        this.notify(`上次位置（段落 ${saved.para}）在当前版本中缺失，无法定位，已回到开头`, 'warn');
      }
    }
    this.state.position = anchor;
    this.state.status = 'ready';
    this.updateProgress();
    this.persistPosition();
    await this.refreshBooksMeta();
    this.invalidateLayout();
    this.setHighlight(anchor);
    this.commit();
  }

  // ---------------------------------------------------------- 布局版本

  private layoutKey(): LayoutKey {
    const s = this.state.settings;
    return {
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
      fontFamily: s.fontFamily,
      width: this.viewport.width,
      height: this.viewport.height,
      fontsReady: this.state.fontsReady,
    };
  }

  /** 排版参数变化：作废旧会话（旧设置异步结果不得覆盖新设置） */
  private invalidateLayout() {
    this.generation++;
    this.state.layoutGeneration = this.generation;
    for (const s of this.sessions.values()) s.cancel();
    this.sessions.clear();
    this.pendingNav = null;
    this.state.chapter = null;
    this.state.currentPage = -1;
    this.state.preparing = false;
    this.state.fallbackReason = null;
    if (this.model && this.viewport.width > 0 && this.viewport.height > 0) {
      const chIdx = this.model.chapterOfPara.get(this.state.position.para) ?? 0;
      this.ensureSession(chIdx);
      this.relocate();
    }
    this.commit();
  }

  private ensureSession(chIdx: number): LayoutSession | null {
    if (!this.model) return null;
    if (this.viewport.width <= 0 || this.viewport.height <= 0) return null; // 视口未就绪不排版
    const existing = this.sessions.get(chIdx);
    if (existing) return existing;
    const info = this.model.chapters[chIdx];
    if (!info) return null;
    const gen = this.generation;
    const paragraphs = this.model.book.paragraphs.slice(info.startIdx, info.startIdx + info.paraCount);
    const key = this.layoutKey();
    const session = new LayoutSession({
      paragraphs,
      chapterIndex: chIdx,
      startIdx: info.startIdx,
      key,
      measurer: this.measurerFactory(key),
      generation: gen,
      isStale: () => gen !== this.generation,
      onUpdate: (s) => this.onSessionUpdate(s),
    });
    this.sessions.set(chIdx, session);
    session.start();
    return session;
  }

  private onSessionUpdate(session: LayoutSession) {
    if (session.chapter.generation !== this.generation) return; // 旧设置结果，丢弃
    if (!this.model) return;
    const curChIdx = this.model.chapterOfPara.get(this.state.position.para) ?? 0;
    if (session.chapter.chapterIndex === curChIdx) {
      this.state.chapter = { ...session.chapter };
      this.relocate(false);
    }
    this.resolvePendingNav();
    this.commit();
  }

  /** 把当前锚点映射到当前布局的页码；排不到就标 preparing */
  private relocate(allowNotify = false) {
    if (!this.model) return;
    const { para, cp } = this.state.position;
    const chIdx = this.model.chapterOfPara.get(para);
    if (chIdx === undefined) {
      if (allowNotify) this.notify(`段落 ${para} 在当前版本中缺失，无法定位`, 'warn');
      return;
    }
    this.state.chapterIndex = chIdx;
    const session = this.ensureSession(chIdx);
    if (!session) return;
    this.state.chapter = { ...session.chapter };
    const ch = session.chapter;
    if (!ch.paginatable) {
      this.state.fallbackReason = ch.fallbackReason;
      this.state.currentPage = -1;
      this.state.preparing = false;
      return;
    }
    this.state.fallbackReason = null;
    const lineIdx = findLineForAnchor(ch.lines, para, cp);
    if (lineIdx < 0) {
      // 锚点段落尚未排到：跳未排区，须等
      this.state.currentPage = -1;
      this.state.preparing = !ch.complete;
      return;
    }
    const page = pageOfLine(ch, lineIdx);
    this.state.currentPage = page;
    this.state.preparing = page < 0 && !ch.complete;
  }

  private resolvePendingNav() {
    const nav = this.pendingNav;
    if (!nav || !this.model) return;
    const session = this.sessions.get(nav.chapter);
    if (!session) return;
    const ch = session.chapter;
    if (nav.kind === 'page') {
      if (ch.pages.length > nav.page) {
        this.pendingNav = null;
        this.gotoPage(nav.chapter, nav.page);
      } else if (ch.complete) {
        this.pendingNav = null; // 页不存在了（布局已变），放弃
      }
    } else {
      if (ch.complete && ch.pages.length > 0) {
        this.pendingNav = null;
        this.gotoPage(nav.chapter, ch.pages.length - 1);
      }
    }
  }

  // ---------------------------------------------------------- 导航

  /** 页 → 该页首行的锚点 */
  private pageAnchor(chIdx: number, pageIdx: number): Anchor | null {
    const session = this.sessions.get(chIdx);
    if (!session) return null;
    const page = session.chapter.pages[pageIdx];
    if (!page) return null;
    const line = session.chapter.lines[page.lineStart];
    if (!line) return null;
    return { para: line.para, cp: line.cpStart };
  }

  private gotoPage(chIdx: number, pageIdx: number) {
    const anchor = this.pageAnchor(chIdx, pageIdx);
    if (!anchor) return;
    this.setPosition(anchor);
    this.state.currentPage = pageIdx;
    this.state.preparing = false;
    this.commit();
  }

  /** 设置位置（持久化），并按当前布局定位页码 */
  private setPosition(anchor: Anchor) {
    this.state.position = anchor;
    this.updateProgress();
    this.persistPosition();
    this.relocate();
  }

  goToAnchor(anchor: Anchor, highlight = true): void {
    if (!this.model) return;
    if (!this.model.paraIdx.has(anchor.para)) {
      this.notify(`段落 ${anchor.para} 在当前版本中缺失，无法定位`, 'warn');
      return;
    }
    this.setPosition(anchor);
    if (highlight) this.setHighlight(anchor);
    this.commit();
  }

  nextPage(): void {
    if (!this.model || this.isContinuous()) return;
    const ch = this.state.chapter;
    if (!ch) return;
    const cur = this.state.currentPage;
    if (cur < 0) return;
    const target = cur + 1;
    if (target < ch.pages.length) {
      this.gotoPage(this.state.chapterIndex, target);
    } else if (!ch.complete) {
      // 下一页还没排出来：等排版推进
      this.pendingNav = { kind: 'page', chapter: this.state.chapterIndex, page: target };
      this.notify('正在排版下一页…', 'info');
    } else if (this.state.chapterIndex + 1 < this.model.chapters.length) {
      const nextCh = this.state.chapterIndex + 1;
      this.ensureSession(nextCh);
      const anchor = { para: this.model.chapters[nextCh].startPara, cp: 0 };
      this.goToAnchor(anchor, false);
    }
  }

  prevPage(): void {
    if (!this.model || this.isContinuous()) return;
    const cur = this.state.currentPage;
    if (cur > 0) {
      this.gotoPage(this.state.chapterIndex, cur - 1);
    } else if (cur === 0 && this.state.chapterIndex > 0) {
      // 上一章末页：正式边界须排完整章才确定，须等
      const prevCh = this.state.chapterIndex - 1;
      const session = this.ensureSession(prevCh);
      if (session && session.chapter.complete && session.chapter.pages.length > 0) {
        this.gotoPage(prevCh, session.chapter.pages.length - 1);
      } else {
        this.pendingNav = { kind: 'chapterEnd', chapter: prevCh };
        this.notify('正在排版上一章，页边界确定后跳转…', 'info');
      }
    }
  }

  goToChapterStart(chIdx: number): void {
    if (!this.model) return;
    const info = this.model.chapters[chIdx];
    if (!info) return;
    this.ensureSession(chIdx);
    this.goToAnchor({ para: info.startPara, cp: 0 });
  }

  goToChapterEnd(chIdx: number): void {
    if (!this.model) return;
    const session = this.ensureSession(chIdx);
    if (!session) return;
    if (session.chapter.complete && session.chapter.pages.length > 0) {
      this.gotoPage(chIdx, session.chapter.pages.length - 1);
      const ch = this.sessions.get(chIdx)!.chapter;
      const lastPage = ch.pages[ch.pages.length - 1];
      const lastLine = ch.lines[lastPage.lineEnd - 1];
      this.setHighlight({ para: lastLine.para, cp: lastLine.cpStart });
    } else {
      // 章末页边界须补齐章首到章末才确定：等
      this.pendingNav = { kind: 'chapterEnd', chapter: chIdx };
      this.notify('章末尚未排出，正在从章首补齐排版…', 'info');
    }
  }

  /** 目录跳转 */
  goToToc(para: number): void {
    this.goToAnchor({ para, cp: 0 });
  }

  // ---------------------------------------------------------- 书签

  async addBookmark(): Promise<void> {
    const { book, position } = this.state;
    if (!book || !this.model) return;
    const idx = this.model.paraIdx.get(position.para);
    if (idx === undefined) return;
    const text = this.model.book.paragraphs[idx].text;
    const bm: Bookmark = {
      id: `bm-${Date.now()}-${this.bookmarkSeq++}`,
      bookId: book.id,
      edition: book.edition,
      para: position.para,
      cp: position.cp,
      excerpt: excerptAround(text, position.cp),
      createdAt: Date.now(),
    };
    await db.saveBookmark(bm);
    this.state.bookmarks = await db.listBookmarks(book.id);
    this.notify(`已加书签：段落 ${bm.para}，码点 ${bm.cp}`, 'info');
    this.commit();
  }

  async removeBookmark(id: string): Promise<void> {
    await db.deleteBookmark(id);
    if (this.state.book) {
      this.state.bookmarks = await db.listBookmarks(this.state.book.id);
    }
    this.commit();
  }

  jumpBookmark(bm: Bookmark): void {
    if (!this.model || !this.state.book) return;
    if (!this.model.paraIdx.has(bm.para)) {
      // 段落缺失：如实说明，不挂去同名标题
      this.notify(
        `无法定位：书签指向段落 ${bm.para}（版本 ${bm.edition}），当前版本 ${this.state.book.edition} 缺少该段落`,
        'warn',
      );
      return;
    }
    this.goToAnchor({ para: bm.para, cp: bm.cp });
  }

  // ---------------------------------------------------------- 设置与视口

  setFontSize(px: number): void {
    this.state.settings = { ...this.state.settings, fontSize: px };
    this.persistSettings();
    this.relayoutKeepingAnchor();
  }

  setLineHeight(mult: number): void {
    this.state.settings = { ...this.state.settings, lineHeight: mult };
    this.persistSettings();
    this.relayoutKeepingAnchor();
  }

  setFontFamily(family: string): void {
    this.state.settings = { ...this.state.settings, fontFamily: family };
    this.persistSettings();
    this.relayoutKeepingAnchor();
  }

  setViewport(width: number, height: number): void {
    const w = Math.max(0, Math.floor(width));
    const h = Math.max(0, Math.floor(height));
    if (w === this.viewport.width && h === this.viewport.height) return;
    const hadValid = this.viewport.width > 0 && this.viewport.height > 0;
    this.viewport = { width: w, height: h };
    if (this.state.status !== 'ready') return;
    if (!hadValid && w > 0 && h > 0) {
      this.invalidateLayout();
    } else if (hadValid) {
      // 改宽后重排，并突出同一文字
      this.relayoutKeepingAnchor();
    }
  }

  /** 重排后锚点不变 ⇒ 继续读原来那句话，并高亮同一文字 */
  private relayoutKeepingAnchor() {
    const anchor = { ...this.state.position };
    this.invalidateLayout();
    this.setHighlight(anchor);
    this.commit();
  }

  setForceContinuous(on: boolean): void {
    this.state.forceContinuous = on;
    this.commit();
  }

  toggleInspect(): void {
    this.state.inspectMode = !this.state.inspectMode;
    this.commit();
  }

  isContinuous(): boolean {
    return this.state.forceContinuous || this.state.fallbackReason !== null;
  }

  // ---------------------------------------------------------- 连续模式滚动定位

  /** 连续模式下滚动时更新位置（段首锚点） */
  setPositionFromScroll(para: number): void {
    if (!this.model || !this.isContinuous()) return;
    if (!this.model.paraIdx.has(para)) return;
    if (this.state.position.para === para && this.state.position.cp === 0) return;
    this.state.position = { para, cp: 0 };
    this.updateProgress();
    this.persistPosition();
    const chIdx = this.model.chapterOfPara.get(para);
    if (chIdx !== undefined) this.state.chapterIndex = chIdx;
    this.commit();
  }

  // ---------------------------------------------------------- 图书导入 / 替换

  async importBookJson(raw: unknown): Promise<void> {
    let book: BookJson;
    try {
      book = validateBookJson(raw);
    } catch (e) {
      this.notify(`图书 JSON 无效：${e instanceof Error ? e.message : String(e)}`, 'warn');
      return;
    }
    const existing = await db.getBook(book.id);
    await db.saveBook(book);
    if (existing && existing.edition !== book.edition) {
      this.notify(
        `已替换图书《${book.title}》：${existing.edition} → ${book.edition}。旧书签按原版本保留`,
        'info',
      );
    } else {
      this.notify(`已导入《${book.title}》（${book.edition}）`, 'info');
    }
    await this.openBook(book.id);
  }

  async importSample(path: string): Promise<void> {
    try {
      const res = await fetch(path);
      await this.importBookJson(await res.json());
    } catch (e) {
      this.notify(`载入示例失败：${e instanceof Error ? e.message : String(e)}`, 'warn');
    }
  }

  // ---------------------------------------------------------- 杂项

  paraText(para: number): string {
    if (!this.model) return '';
    const idx = this.model.paraIdx.get(para);
    return idx === undefined ? '' : this.model.book.paragraphs[idx].text;
  }

  /** 章列表（目录/导航用） */
  chaptersInfo() {
    return this.model?.chapters ?? [];
  }

  /** 某章的全部段落 */
  chapterParagraphs(chIdx: number) {
    if (!this.model) return [];
    const info = this.model.chapters[chIdx];
    if (!info) return [];
    return this.model.book.paragraphs.slice(info.startIdx, info.startIdx + info.paraCount);
  }

  /** 当前内容区尺寸 px */
  viewportSize() {
    return { ...this.viewport };
  }

  /** 段落是否存在（书签定位检查） */
  hasPara(para: number): boolean {
    return this.model?.paraIdx.has(para) ?? false;
  }

  /** 段落号 → 章下标（句级跟读按章组队用） */
  chapterIndexOf(para: number): number | undefined {
    return this.model?.chapterOfPara.get(para);
  }

  private async refreshBooksMeta(): Promise<void> {
    const books = await db.listBooks();
    this.state.booksMeta = books.map((b) => ({ id: b.id, title: b.title, edition: b.edition }));
  }

  paraCpLength(para: number): number {
    return codePointLength(this.paraText(para));
  }

  private updateProgress() {
    if (!this.model) return;
    const total = this.model.book.paragraphs.length;
    const idx = this.model.paraIdx.get(this.state.position.para) ?? 0;
    const cpLen = Math.max(1, this.paraCpLength(this.state.position.para));
    this.state.progress = Math.min(1, (idx + this.state.position.cp / cpLen) / total);
  }

  private setHighlight(anchor: Anchor) {
    this.state.highlight = { para: anchor.para, cp: anchor.cp, seq: ++this.highlightSeq };
  }

  notify(text: string, kind: 'info' | 'warn' = 'info'): void {
    const id = ++this.noticeSeq;
    this.state.notices = [...this.state.notices, { id, text, kind }];
    this.commit();
    setTimeout(() => {
      this.state.notices = this.state.notices.filter((n) => n.id !== id);
      this.commit();
    }, 6000);
  }

  private persistPosition() {
    if (!this.state.book) return;
    const bookId = this.state.book.id;
    const pos = { ...this.state.position };
    if (this.savePosTimer) clearTimeout(this.savePosTimer);
    this.savePosTimer = setTimeout(() => {
      void db.savePosition({ ...pos, bookId, updatedAt: Date.now() });
    }, 300);
  }

  private persistSettings() {
    const settings = this.state.settings;
    if (this.saveSettingsTimer) clearTimeout(this.saveSettingsTimer);
    this.saveSettingsTimer = setTimeout(() => {
      void db.saveSettings(settings);
    }, 300);
  }
}

export const store = new ReaderStore();
