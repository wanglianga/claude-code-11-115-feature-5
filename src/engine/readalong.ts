/**
 * 句级跟读播放引擎：本地 WAV 句片 + 稳定原文范围，不接外部语音、不猜词级时间。
 *
 * 关键不变式：
 *  - 状态分清 播放(playing) / 就绪(ready) / 缓冲(buffering) / 停止(idle)；
 *  - 片段“真的开始”（backend onStarted）才回调 onSentenceStart —— 此刻才切高亮；
 *  - 暂停只冻结句内音频实际时间（ready），续播从同一音频时间继续；
 *  - 变速只改速率，句内进度永远以音频实际时间为准，不按墙钟硬加；
 *  - 缺文件 / 解码失败 ⇒ onSentenceTodo 点明该句待办，队列停在该句，
 *    绝不当静音跳过；重试（retry/playFrom）即缺片恢复；
 *  - 每次换队列 / 跳句 / 停止都会使旧 epoch 失效：旧加载结果、旧 ended
 *    事件一律丢弃，绝不能推进新队列；
 *  - 队列自然播完 ⇒ 停止（idle）并回调 onQueueEnd，不自动翻页、不自动进下一章。
 *
 * 两种解码调度（顺序与原文绑定完全相同，只是加载时机不同）：
 *  - whole-chapter 整章先解：开播前解码全章，起步等待与内存较多，
 *    之后连续播放与跳句都直接（无需缓冲）；
 *  - per-sentence 按句预取：只保持“当前句 + 向前预取窗口”，先听、
 *    少解未听内容；远跳要缓冲并取消窗口外的在途预取。
 */

export type PlayState = 'idle' | 'buffering' | 'ready' | 'playing';

export type ScheduleMode = 'whole-chapter' | 'per-sentence';

/** 队列中的一句：清单条目 + 队列序号（原文范围在 store 层已校验） */
export interface SentenceRef {
  id: string;
  /** 稳定段落号 */
  para: number;
  cpStart: number;
  cpEnd: number;
  /** 该句原文（与当前图书逐字比对过） */
  text: string;
  /** 本地 WAV 路径 */
  src: string;
  /** 队列内序号（0 起） */
  index: number;
}

/** 已解码句片（后端持有的不透明句柄，时长为音频实际时长） */
export interface LoadedClip {
  duration: number;
}

/**
 * 音频后端：浏览器为 fetch + HTMLAudioElement（src/audio/htmlAudioBackend.ts），
 * 测试注入假后端。所有事件都带 clip 句柄，引擎只认“当前片段”的事件。
 */
export interface AudioBackend {
  /** 取回并解码一句；signal 用于取消（取消必须 reject 且不算失败） */
  load(src: string, signal: AbortSignal): Promise<LoadedClip>;
  /** 播放已解码句片：从 offset 秒（音频实际时间）起，速率 rate */
  play(clip: LoadedClip, offset: number, rate: number): void;
  /** 续播：从暂停时的音频实际时间继续 */
  resume(): void;
  /** 暂停：冻结句内进度（音频实际时间保持不变） */
  pause(): void;
  /** 停止当前发声（不得再触发该片段的 ended） */
  stop(): void;
  /** 变速：只改速率，不动音频实际时间 */
  setRate(rate: number): void;
  /** 当前片段内的音频实际时间（秒） */
  currentTime(): number;
  /** 释放句片资源 */
  release(clip: LoadedClip): void;
  /** 片段真的开始发声 */
  onStarted: ((clip: LoadedClip) => void) | null;
  /** 片段自然播完 */
  onEnded: ((clip: LoadedClip) => void) | null;
  /** 播放中途出错 */
  onError: ((clip: LoadedClip) => void) | null;
}

export interface EngineSnapshot {
  state: PlayState;
  chapterKey: string | null;
  queueLength: number;
  /** 当前句在队列中的序号；-1 = 无 */
  currentIndex: number;
  rate: number;
  mode: ScheduleMode;
  /** 已解码持有的句片数（准备量） */
  preparedCount: number;
  /** 解码/取回进行中的句片数（等待量） */
  inflightCount: number;
  /** 当前句句内音频实际时间（秒） */
  currentOffset: number;
  /** 当前句片音频实际时长（秒） */
  currentDuration: number;
}

export interface ReadalongEngineOptions {
  backend: AudioBackend;
  mode?: ScheduleMode;
  /** per-sentence 模式：当前句之后预取的句数 */
  lookahead?: number;
  rate?: number;
  onChange: (snap: EngineSnapshot) => void;
  /** 片段真的开始才回调（此刻才允许切高亮） */
  onSentenceStart: (s: SentenceRef) => void;
  /** 缺文件 / 解码失败：点明该句待办（不跳过） */
  onSentenceTodo: (s: SentenceRef, reason: string) => void;
  /** 某句句片解码就绪（缺片恢复后清除待办用） */
  onSentenceReady: (s: SentenceRef) => void;
  /** 队列自然播完：停止，不自动翻页 */
  onQueueEnd: (last: SentenceRef) => void;
}

const DEFAULT_LOOKAHEAD = 2;

export class ReadalongEngine {
  private backend: AudioBackend;
  private opts: ReadalongEngineOptions;
  private mode: ScheduleMode;
  private lookahead: number;
  private rate: number;

  private queue: SentenceRef[] = [];
  private chapterKey: string | null = null;
  private state: PlayState = 'idle';
  private currentIndex = -1;
  private currentClip: LoadedClip | null = null;

  /** 已解码句片：句 id → clip */
  private clips = new Map<string, LoadedClip>();
  /** 在途加载：句 id → 取消器与所属队列 epoch */
  private inflight = new Map<string, { controller: AbortController; epoch: number }>();
  /** 队列 epoch：换章 / 停止时 +1，旧队列的异步结果一律作废 */
  private queueEpoch = 0;
  /** 播放意图 token：跳句 / 连播时 +1，过期意图不得开播 */
  private playToken = 0;
  private pendingPlay: { index: number; offset: number; token: number } | null = null;
  /** 最近已通报开播的句 id：同句续播不重复切高亮 */
  private announcedId: string | null = null;

  constructor(opts: ReadalongEngineOptions) {
    this.opts = opts;
    this.backend = opts.backend;
    this.mode = opts.mode ?? 'per-sentence';
    this.lookahead = opts.lookahead ?? DEFAULT_LOOKAHEAD;
    this.rate = opts.rate ?? 1;
    this.backend.onStarted = (clip) => this.handleStarted(clip);
    this.backend.onEnded = (clip) => this.handleEnded(clip);
    this.backend.onError = (clip) => this.handlePlayError(clip);
  }

  // ------------------------------------------------------------ 队列

  /** 换章 / 换书：作废旧队列（在途加载取消、旧事件失效），不自动开播 */
  setQueue(chapterKey: string, sentences: SentenceRef[]): void {
    this.queueEpoch++;
    this.playToken++;
    this.currentClip = null; // 先摘掉当前片段：旧 ended 事件不再被认领
    this.abortInflight();
    this.backend.stop();
    for (const clip of this.clips.values()) this.backend.release(clip);
    this.clips.clear();
    this.queue = sentences;
    this.chapterKey = chapterKey;
    this.state = 'idle';
    this.currentIndex = -1;
    this.pendingPlay = null;
    this.announcedId = null;
    this.emit();
  }

  // ------------------------------------------------------------ 播放控制

  /** 开始 / 选句 / 跳句：从某句句首开播（远跳会缓冲并取消窗口外预取） */
  playFrom(index: number, offset = 0): void {
    const s = this.queue[index];
    if (!s) return;
    const token = ++this.playToken;
    this.currentClip = null; // 先摘掉当前片段，再停旧片段
    this.backend.stop();
    this.currentIndex = index;
    this.pendingPlay = { index, offset, token };
    this.state = 'buffering';
    this.scheduleLoads(index);
    this.tryStartPending();
    this.emit();
  }

  /** 暂停：冻结句内进度（仅在播放中有效） */
  pause(): void {
    if (this.state !== 'playing') return;
    this.backend.pause();
    this.state = 'ready';
    this.emit();
  }

  /** 续播：从暂停时的音频实际时间继续（仅在就绪态有效） */
  resume(): void {
    if (this.state !== 'ready') return;
    this.backend.setRate(this.rate);
    this.backend.resume();
    // 状态在 onStarted（真的开始）后转 playing
  }

  /** 停止 / 关闭：清空播放意图，不自动翻页；已解码句片保留以便重开 */
  stop(): void {
    this.queueEpoch++;
    this.playToken++;
    this.currentClip = null; // 先摘掉当前片段，再停旧片段
    this.abortInflight();
    this.backend.stop();
    this.state = 'idle';
    this.currentIndex = -1;
    this.pendingPlay = null;
    this.announcedId = null;
    this.emit();
  }

  /** 缺片恢复：重试某句（重新取回解码，成功即开播） */
  retry(index: number): void {
    if (!this.queue[index]) return;
    this.playFrom(index, 0);
  }

  /** 变速：按音频实际时间换算 —— 句内进度不动，只改速率 */
  setRate(rate: number): void {
    if (!(rate > 0) || rate === this.rate) return;
    this.rate = rate;
    this.backend.setRate(rate);
    this.emit();
  }

  /** 切换解码调度：顺序与原文绑定不变，只改加载时机 */
  setMode(mode: ScheduleMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.currentIndex >= 0 && this.state !== 'idle') {
      this.scheduleLoads(this.currentIndex);
    }
    this.emit();
  }

  // ------------------------------------------------------------  introspection

  currentSentence(): SentenceRef | null {
    return this.currentIndex >= 0 ? (this.queue[this.currentIndex] ?? null) : null;
  }

  snapshot(): EngineSnapshot {
    return {
      state: this.state,
      chapterKey: this.chapterKey,
      queueLength: this.queue.length,
      currentIndex: this.currentIndex,
      rate: this.rate,
      mode: this.mode,
      preparedCount: this.clips.size,
      inflightCount: this.inflight.size,
      currentOffset:
        (this.state === 'playing' || this.state === 'ready') && this.currentClip
          ? this.backend.currentTime()
          : 0,
      currentDuration: this.currentClip?.duration ?? 0,
    };
  }

  // ------------------------------------------------------------ 内部：加载调度

  /** 按调度模式保证句片加载；两种模式的队列顺序与原文绑定相同 */
  private scheduleLoads(center: number): void {
    if (this.mode === 'whole-chapter') {
      // 整章先解：全部句片都发起解码（起步等待、内存较多，跳句直接）
      for (const s of this.queue) this.ensureLoad(s);
      return;
    }
    // 按句预取：只保持 [center, center+lookahead] 窗口
    const last = Math.min(this.queue.length - 1, center + this.lookahead);
    for (const [id, rec] of this.inflight) {
      const idx = this.queue.findIndex((s) => s.id === id);
      if (idx < center || idx > last) {
        rec.controller.abort(); // 远跳：取消窗口外的在途预取
        this.inflight.delete(id);
      }
    }
    for (const [id, clip] of this.clips) {
      const idx = this.queue.findIndex((s) => s.id === id);
      if (idx >= 0 && (idx < center || idx > last)) {
        this.backend.release(clip); // 少解未听内容：身后与远方句片不占用内存
        this.clips.delete(id);
      }
    }
    for (let i = center; i <= last; i++) this.ensureLoad(this.queue[i]);
  }

  private ensureLoad(s: SentenceRef): void {
    if (this.clips.has(s.id) || this.inflight.has(s.id)) return;
    const controller = new AbortController();
    const epoch = this.queueEpoch;
    this.inflight.set(s.id, { controller, epoch });
    this.backend
      .load(s.src, controller.signal)
      .then((clip) => {
        this.inflight.delete(s.id);
        if (epoch !== this.queueEpoch) {
          this.backend.release(clip); // 旧队列的加载结果：作废
          this.emit();
          return;
        }
        this.clips.set(s.id, clip);
        this.opts.onSentenceReady(s);
        this.tryStartPending();
        this.emit();
      })
      .catch((err: unknown) => {
        this.inflight.delete(s.id);
        if (controller.signal.aborted) {
          this.emit(); // 取消不算失败（远跳/换章/停止）
          return;
        }
        if (epoch !== this.queueEpoch) {
          this.emit();
          return;
        }
        // 缺文件 / 解码失败：点明该句待办，绝不当静音跳过
        const reason = err instanceof Error ? err.message : String(err);
        this.opts.onSentenceTodo(s, reason);
        if (this.pendingPlay && this.pendingPlay.index === s.index) {
          this.pendingPlay = null;
          this.state = 'idle'; // 停在该句等待重试或另选，不自动推进
          this.currentClip = null;
        }
        this.emit();
      });
  }

  private abortInflight(): void {
    for (const rec of this.inflight.values()) rec.controller.abort();
    this.inflight.clear();
  }

  /** 待播句的句片就绪（且整章先解模式下全章解码完毕）⇒ 开播 */
  private tryStartPending(): void {
    const pp = this.pendingPlay;
    if (!pp || pp.token !== this.playToken) return;
    const s = this.queue[pp.index];
    if (!s) return;
    const clip = this.clips.get(s.id);
    if (!clip) return; // 缓冲中：等解码
    if (this.mode === 'whole-chapter' && this.inflight.size > 0) return; // 起步等待全章
    this.pendingPlay = null;
    this.currentClip = clip;
    this.backend.play(clip, pp.offset, this.rate);
    // state 保持 buffering，直到 backend onStarted（真的开始）
  }

  // ------------------------------------------------------------ 内部：后端事件

  private handleStarted(clip: LoadedClip): void {
    if (clip !== this.currentClip) return; // 旧片段事件：忽略
    this.state = 'playing';
    const s = this.currentSentence();
    // 真的开始才切高亮；同句续播（暂停→续播）不重复切
    if (s && s.id !== this.announcedId) {
      this.announcedId = s.id;
      this.opts.onSentenceStart(s);
    }
    this.emit();
  }

  private handleEnded(clip: LoadedClip): void {
    if (clip !== this.currentClip) return; // 旧结束事件绝不能推进新队列
    if (this.state !== 'playing') return;
    this.currentClip = null;
    this.advance();
  }

  private handlePlayError(clip: LoadedClip): void {
    if (clip !== this.currentClip) return;
    const s = this.currentSentence();
    this.currentClip = null;
    if (s) this.opts.onSentenceTodo(s, '播放中途出错');
    this.state = 'idle';
    this.emit();
  }

  /** 连播下一句；队列播完 ⇒ 停止，不自动翻页 */
  private advance(): void {
    const next = this.currentIndex + 1;
    if (next >= this.queue.length) {
      const last = this.queue[this.currentIndex];
      this.state = 'idle';
      this.currentIndex = -1;
      this.pendingPlay = null;
      if (last) this.opts.onQueueEnd(last);
      this.emit();
      return;
    }
    const token = ++this.playToken;
    this.currentIndex = next;
    this.pendingPlay = { index: next, offset: 0, token };
    this.state = 'buffering';
    this.scheduleLoads(next); // 窗口前移：取消远方预取、释放身后句片
    this.tryStartPending(); // 预取命中则立即开播
    this.emit();
  }

  private emit(): void {
    this.opts.onChange(this.snapshot());
  }
}
