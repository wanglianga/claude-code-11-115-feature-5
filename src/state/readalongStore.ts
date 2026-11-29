/**
 * 句级跟读 store：语音清单载入与原文校验、播放状态、与阅读器联动。
 *
 * 原文绑定：清单每句带（段落号, cpStart, cpEnd, text），载入后逐句与当前
 * 图书比对 —— 段落缺失、范围越界或原文已变 ⇒ 拒该句（rejected）：
 * 资料保留、不播、也绝不把高亮挪到邻句。换书 / 换版 ⇒ 停止并重新校验。
 *
 * 联动：片段真的开始（引擎 onSentenceStart）才把阅读位置移到该句句首
 * （文字跟真正发声的句子走）；停止 / 播完不自动翻页。
 */

import type {
  AudioBackend,
  EngineSnapshot,
  PlayState,
  ScheduleMode,
  SentenceRef,
} from '../engine/readalong';
import { ReadalongEngine } from '../engine/readalong';
import { HtmlAudioBackend } from '../audio/htmlAudioBackend';
import { codePointLength, sliceByCp } from '../engine/grapheme';
import type { ReaderStore } from './readerStore';

// ------------------------------------------------------------ 清单格式

export interface ManifestSentence {
  id: string;
  /** 稳定段落号 */
  para: number;
  cpStart: number;
  cpEnd: number;
  /** 该句原文：与当前图书逐字比对，不符即拒该句 */
  text: string;
  /** 本地 WAV 路径（相对站点根） */
  src: string;
}

export interface AudioManifest {
  bookId: string;
  format?: number;
  sentences: ManifestSentence[];
}

// ------------------------------------------------------------ 视图模型

export type SentenceMark = 'ok' | 'todo' | 'rejected';

export interface SentenceView extends ManifestSentence {
  /** 清单内全局序号（展示用；队列序号在引擎侧另算） */
  index: number;
  chapterIndex: number;
  /** ok 可播；todo 缺文件/解码失败待办；rejected 对应文本已无（拒该句） */
  mark: SentenceMark;
  reason: string | null;
}

export interface ActiveSentence {
  id: string;
  para: number;
  cpStart: number;
  cpEnd: number;
}

export interface ReadalongState {
  loading: boolean;
  /** 本书有可用语音清单 */
  available: boolean;
  state: PlayState;
  /** 当前队列所在章（-1 = 无队列） */
  queueChapter: number;
  currentId: string | null;
  rate: number;
  mode: ScheduleMode;
  /** 已解码句片数（准备量） */
  preparedCount: number;
  /** 解码/取回进行中（等待量） */
  inflightCount: number;
  /** 当前高亮句（真的开始才设置；停止/换章清除） */
  active: ActiveSentence | null;
  /** 句子标记变更计数：面板据此重取列表 */
  seq: number;
}

const PREFS_KEY = 'ebook-reader:readalong';

interface Prefs {
  rate?: number;
  mode?: ScheduleMode;
}

function loadPrefs(): Prefs {
  try {
    if (typeof localStorage === 'undefined') return {};
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Prefs;
  } catch {
    return {};
  }
}

const defaultFetchManifest = async (bookId: string): Promise<AudioManifest | null> => {
  const res = await fetch(`/audio/${bookId}/manifest.json`);
  if (!res.ok) return null;
  return (await res.json()) as AudioManifest;
};

export interface ReadalongDeps {
  backend?: AudioBackend;
  fetchManifest?: (bookId: string) => Promise<AudioManifest | null>;
}

export class ReadalongStore {
  private listeners = new Set<() => void>();
  private reader: ReaderStore | null = null;
  private engine: ReadalongEngine;
  private fetchManifest: (bookId: string) => Promise<AudioManifest | null>;
  /** 当前书的全部句子（含被拒的：保资料） */
  private all: SentenceView[] = [];
  /** 当前队列（引擎侧，队列序号 0 起） */
  private queue: SentenceRef[] = [];
  private queueChapterIdx = -1;
  private bookKey: string | null = null;
  private loadSeq = 0;

  state: ReadalongState = {
    loading: false,
    available: false,
    state: 'idle',
    queueChapter: -1,
    currentId: null,
    rate: 1,
    mode: 'per-sentence',
    preparedCount: 0,
    inflightCount: 0,
    active: null,
    seq: 0,
  };

  constructor(deps?: ReadalongDeps) {
    this.fetchManifest = deps?.fetchManifest ?? defaultFetchManifest;
    const prefs = loadPrefs();
    this.state.rate = prefs.rate ?? 1;
    this.state.mode = prefs.mode ?? 'per-sentence';
    this.engine = new ReadalongEngine({
      backend: deps?.backend ?? new HtmlAudioBackend(),
      mode: this.state.mode,
      rate: this.state.rate,
      onChange: (snap) => this.onEngineChange(snap),
      onSentenceStart: (s) => this.onSentenceStart(s),
      onSentenceTodo: (s, reason) => this.onSentenceTodo(s, reason),
      onSentenceReady: (s) => this.onSentenceReady(s),
      onQueueEnd: () => this.onQueueEnd(),
    });
  }

  // ------------------------------------------------------------ React 集成

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): ReadalongState => this.state;

  private commit() {
    this.state = { ...this.state };
    this.listeners.forEach((fn) => fn());
  }

  // ------------------------------------------------------------ 与阅读器挂钩

  attach(reader: ReaderStore): void {
    this.reader = reader;
    const check = () => {
      const b = reader.state.book;
      const key = b ? `${b.id}@${b.edition}` : null;
      if (key !== this.bookKey) {
        this.bookKey = key;
        void this.reload();
      }
    };
    reader.subscribe(check);
    check();
  }

  /** 换书 / 换版：停止播放（关闭语义），重新载入清单并逐句校验 */
  private async reload(): Promise<void> {
    const seq = ++this.loadSeq;
    this.engine.setQueue('none', []); // 停止并清空旧队列（在途加载取消）
    this.queueChapterIdx = -1;
    this.all = [];
    this.state.active = null;
    this.state.available = false;
    this.state.loading = true;
    this.state.queueChapter = -1;
    this.state.currentId = null;
    this.commit();

    const reader = this.reader;
    const book = reader?.state.book;
    if (!reader || !book) {
      this.state.loading = false;
      this.commit();
      return;
    }
    let manifest: AudioManifest | null = null;
    try {
      manifest = await this.fetchManifest(book.id);
    } catch {
      manifest = null;
    }
    if (seq !== this.loadSeq) return; // 等待期间又换书：旧结果作废
    if (!manifest) {
      this.state.loading = false;
      this.commit();
      return;
    }
    if (manifest.bookId !== book.id) {
      reader.notify(`语音清单属于 ${manifest.bookId}，与当前图书不符，未启用`, 'warn');
      this.state.loading = false;
      this.commit();
      return;
    }
    this.all = manifest.sentences.map((m, i) => this.validateSentence(reader, m, i));
    this.state.available = true;
    this.state.loading = false;
    const rejected = this.all.filter((s) => s.mark === 'rejected').length;
    if (rejected > 0) {
      reader.notify(
        `语音清单中 ${rejected} 句的原文在当前版本缺失或已变，已拒播（资料保留，不亮邻句）`,
        'warn',
      );
    }
    this.commit();
  }

  /** 逐句校验原文绑定：对应文本已无 ⇒ 拒该句（保资料） */
  private validateSentence(
    reader: ReaderStore,
    m: ManifestSentence,
    index: number,
  ): SentenceView {
    const chapterIndex = reader.chapterIndexOf(m.para) ?? -1;
    let mark: SentenceMark = 'ok';
    let reason: string | null = null;
    if (!reader.hasPara(m.para)) {
      mark = 'rejected';
      reason = `对应文本已无：段落 ${m.para} 缺失`;
    } else {
      const text = reader.paraText(m.para);
      const len = codePointLength(text);
      if (!(m.cpStart >= 0 && m.cpStart < m.cpEnd && m.cpEnd <= len)) {
        mark = 'rejected';
        reason = '原文范围越界';
      } else if (sliceByCp(text, m.cpStart, m.cpEnd) !== m.text) {
        mark = 'rejected';
        reason = '对应文本已变';
      }
    }
    return { ...m, index, chapterIndex, mark, reason };
  }

  // ------------------------------------------------------------ 播放动作

  /** ▶：就绪态续播；停止态从当前阅读位置所在的句子开始听 */
  listen(): void {
    const reader = this.reader;
    if (!reader || !this.state.available) return;
    const st = this.state.state;
    if (st === 'ready') {
      this.engine.resume();
      return;
    }
    if (st === 'playing' || st === 'buffering') return;
    const anchor = reader.state.position;
    const chIdx = reader.chapterIndexOf(anchor.para);
    if (chIdx === undefined) return;
    this.ensureQueue(chIdx);
    const idx = this.queue.findIndex(
      (s) => s.para > anchor.para || (s.para === anchor.para && s.cpEnd > anchor.cp),
    );
    if (idx < 0) {
      reader.notify('当前位置之后没有可播的句子', 'info');
      return;
    }
    this.engine.playFrom(idx);
  }

  pause(): void {
    this.engine.pause();
  }

  /** 停止 / 关闭：清空高亮，不自动翻页 */
  stopPlayback(): void {
    this.engine.stop();
    this.state.active = null;
    this.commit();
  }

  /** 选句：跳句播放；被拒的句明确拒播（不亮邻句） */
  selectSentence(id: string): void {
    const view = this.all.find((s) => s.id === id);
    if (!view || !this.reader) return;
    if (view.mark === 'rejected') {
      this.reader.notify(`该句${view.reason ?? '原文缺失'}，已拒播（资料保留）`, 'warn');
      return;
    }
    this.ensureQueue(view.chapterIndex);
    const idx = this.queue.findIndex((s) => s.id === id);
    if (idx < 0) return;
    this.engine.playFrom(idx);
  }

  /** 缺片恢复：重试该句（重新取回解码，成功即播） */
  retrySentence(id: string): void {
    const view = this.all.find((s) => s.id === id);
    if (!view) return;
    if (view.mark === 'todo') {
      view.mark = 'ok';
      view.reason = null;
      this.state.seq++;
      this.commit();
    }
    this.selectSentence(id);
  }

  /** 变速：按音频实际时间换算（句内进度不动） */
  setRate(rate: number): void {
    this.engine.setRate(rate);
    this.state.rate = rate;
    this.persistPrefs();
    this.commit();
  }

  /** 切换解码调度（整章先解 / 按句预取）：顺序与原文绑定不变 */
  setMode(mode: ScheduleMode): void {
    this.engine.setMode(mode);
    this.state.mode = mode;
    this.persistPrefs();
    this.commit();
  }

  // ------------------------------------------------------------ 查询

  /** 某章的全部句子（含被拒句：面板展示用） */
  sentencesOfChapter(chIdx: number): SentenceView[] {
    return this.all.filter((s) => s.chapterIndex === chIdx);
  }

  /** 对应文本已无且段落整段缺失的被拒句（无法归入任何现存章：单列一节） */
  rejectedOrphans(): SentenceView[] {
    return this.all.filter((s) => s.mark === 'rejected' && s.chapterIndex === -1);
  }

  /** 全部句子（保资料：含被拒句） */
  allSentences(): SentenceView[] {
    return this.all;
  }

  /** 当前句句内音频实际时间 / 时长（播放条轮询用） */
  currentProgress(): { offset: number; duration: number } {
    const snap = this.engine.snapshot();
    return { offset: snap.currentOffset, duration: snap.currentDuration };
  }

  // ------------------------------------------------------------ 引擎回调

  private onEngineChange(snap: EngineSnapshot): void {
    this.state.state = snap.state;
    this.state.preparedCount = snap.preparedCount;
    this.state.inflightCount = snap.inflightCount;
    this.state.rate = snap.rate;
    this.state.mode = snap.mode;
    const cur = this.engine.currentSentence();
    this.state.currentId = cur?.id ?? null;
    this.commit();
  }

  private onSentenceStart(s: SentenceRef): void {
    // 片段真的开始才切高亮
    this.state.active = { id: s.id, para: s.para, cpStart: s.cpStart, cpEnd: s.cpEnd };
    // 文字跟真正发声的句子走（不触发字素闪烁高亮）
    this.reader?.goToAnchor({ para: s.para, cp: s.cpStart }, false);
    this.commit();
  }

  private onSentenceTodo(s: SentenceRef, reason: string): void {
    const v = this.all.find((x) => x.id === s.id);
    if (v) {
      v.mark = 'todo';
      v.reason = reason;
    }
    this.state.seq++;
    this.reader?.notify(
      `第 ${s.index + 1} 句缺文件或解码失败，已标记待办（不当静音跳过）：${reason}`,
      'warn',
    );
    this.commit();
  }

  private onSentenceReady(s: SentenceRef): void {
    const v = this.all.find((x) => x.id === s.id);
    if (v && v.mark === 'todo') {
      v.mark = 'ok';
      v.reason = null;
      this.state.seq++;
      this.commit();
    }
  }

  private onQueueEnd(): void {
    // 队列播完：停止，不自动翻页、不自动进下一章
    this.state.active = null;
    this.reader?.notify('本章播放完毕', 'info');
    this.commit();
  }

  // ------------------------------------------------------------ 内部

  private ensureQueue(chIdx: number): void {
    if (this.queueChapterIdx === chIdx) return;
    const book = this.reader?.state.book;
    const key = `${book?.id ?? 'none'}@${book?.edition ?? ''}:ch${chIdx}`;
    this.queue = this.all
      .filter((s) => s.chapterIndex === chIdx && s.mark !== 'rejected')
      .map((s, i) => ({
        id: s.id,
        para: s.para,
        cpStart: s.cpStart,
        cpEnd: s.cpEnd,
        text: s.text,
        src: s.src,
        index: i,
      }));
    this.engine.setQueue(key, this.queue);
    this.queueChapterIdx = chIdx;
    this.state.queueChapter = chIdx;
  }

  private persistPrefs(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ rate: this.state.rate, mode: this.state.mode }),
      );
    } catch {
      /* 忽略持久化失败 */
    }
  }
}

export const readalong = new ReadalongStore();
