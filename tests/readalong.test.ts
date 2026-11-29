/**
 * 句级跟读引擎：状态机、两种解码调度、缺片待办、旧事件隔离。
 *
 * 关键场景（题面要求）：
 *  - 暂停保句内进度；变速按音频实际时间换算，不按墙钟硬加；
 *  - 片段真的开始才算开播（切高亮的时机）；
 *  - 缺文件/解码失败点明待办，不当静音跳过；恢复后可续；
 *  - 整章先解：起步等待、准备量=全章、跳句直接；
 *    按句预取：先听、准备量有界、远跳缓冲并取消在途预取；
 *  - 三句首句中途跳末句、随即换章：检查准备量与等待，
 *    旧结束事件绝不能推进新队列。
 */
import { describe, expect, it } from 'vitest';
import {
  ReadalongEngine,
  type AudioBackend,
  type LoadedClip,
  type ScheduleMode,
  type SentenceRef,
} from '../src/engine/readalong';

// ------------------------------------------------------------ 假音频后端

class FakeBackend implements AudioBackend {
  durations = new Map<string, number>();
  failSrcs = new Set<string>();
  pending = new Map<string, { resolve: (c: LoadedClip) => void; reject: (e: unknown) => void }>();
  aborted: string[] = [];
  released: LoadedClip[] = [];
  plays: Array<{ clip: LoadedClip; offset: number; rate: number }> = [];
  current: { clip: LoadedClip; offset: number; rate: number } | null = null;
  autoStart = true;
  onStarted: ((clip: LoadedClip) => void) | null = null;
  onEnded: ((clip: LoadedClip) => void) | null = null;
  onError: ((clip: LoadedClip) => void) | null = null;

  load(src: string, signal: AbortSignal): Promise<LoadedClip> {
    if (this.failSrcs.has(src)) return Promise.reject(new Error('缺文件（HTTP 404）'));
    return new Promise<LoadedClip>((resolve, reject) => {
      if (signal.aborted) {
        this.aborted.push(src);
        reject(new DOMException('已取消', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', () => {
        this.aborted.push(src);
        this.pending.delete(src);
        reject(new DOMException('已取消', 'AbortError'));
      });
      this.pending.set(src, {
        resolve: (clip) => {
          this.pending.delete(src);
          resolve(clip);
        },
        reject,
      });
    });
  }

  /** 测试：让某句解码完成 */
  completeLoad(src: string): LoadedClip | null {
    const p = this.pending.get(src);
    if (!p) return null;
    const clip: LoadedClip = { duration: this.durations.get(src) ?? 2 };
    p.resolve(clip);
    return clip;
  }

  play(clip: LoadedClip, offset: number, rate: number): void {
    this.current = { clip, offset, rate };
    this.plays.push({ clip, offset, rate });
    if (this.autoStart) this.onStarted?.(clip);
  }
  resume(): void {
    if (this.current) this.onStarted?.(this.current.clip);
  }
  pause(): void {
    /* 冻结 current.offset */
  }
  stop(): void {
    this.current = null;
  }
  setRate(rate: number): void {
    if (this.current) this.current.rate = rate; // 不动 offset（音频实际时间）
  }
  currentTime(): number {
    return this.current?.offset ?? 0;
  }
  release(clip: LoadedClip): void {
    this.released.push(clip);
  }

  /** 测试：音频实际时间前进 dt 秒（按当前速率）；越过句尾自动触发 ended */
  advanceTime(dt: number): void {
    if (!this.current) return;
    this.current.offset += dt * this.current.rate;
    if (this.current.offset >= this.current.clip.duration) {
      const clip = this.current.clip;
      this.onEnded?.(clip);
    }
  }

  fireStarted(clip: LoadedClip): void {
    this.onStarted?.(clip);
  }
  fireEnded(clip: LoadedClip): void {
    this.onEnded?.(clip);
  }
}

// ------------------------------------------------------------ 测试工具

const tick = () => new Promise((r) => setTimeout(r, 0));

let seq = 0;
function makeQueue(ch: string, n: number): SentenceRef[] {
  return Array.from({ length: n }, (_, i) => {
    seq++;
    return {
      id: `${ch}-s${i}`,
      para: 100 + seq,
      cpStart: 0,
      cpEnd: 5,
      text: `句子${seq}。`,
      src: `audio/${ch}/s${i}.wav`,
      index: i,
    };
  });
}

interface Harness {
  engine: ReadalongEngine;
  backend: FakeBackend;
  started: string[];
  todos: string[];
  readyIds: string[];
  queueEnds: string[];
}

function harness(mode: ScheduleMode, lookahead = 1): Harness {
  const backend = new FakeBackend();
  const started: string[] = [];
  const todos: string[] = [];
  const readyIds: string[] = [];
  const queueEnds: string[] = [];
  const engine = new ReadalongEngine({
    backend,
    mode,
    lookahead,
    onChange: () => {},
    onSentenceStart: (s) => started.push(s.id),
    onSentenceTodo: (s) => todos.push(s.id),
    onSentenceReady: (s) => readyIds.push(s.id),
    onQueueEnd: (last) => queueEnds.push(last.id),
  });
  return { engine, backend, started, todos, readyIds, queueEnds };
}

// ------------------------------------------------------------ 用例

describe('跟读引擎：播放/就绪/缓冲/停止', () => {
  it('开始、暂停保句内进度、续播、停止', async () => {
    const { engine, backend, started } = harness('per-sentence');
    const q = makeQueue('a', 3);
    engine.setQueue('a', q);
    engine.playFrom(0);
    expect(engine.snapshot().state).toBe('buffering'); // 解码未完成：等待
    expect(engine.snapshot().inflightCount).toBe(2); // 当前句 + 预取 1 句
    backend.completeLoad(q[0].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([q[0].id]); // 真的开始才回调

    backend.advanceTime(0.8);
    engine.pause();
    expect(engine.snapshot().state).toBe('ready');
    expect(engine.snapshot().currentOffset).toBeCloseTo(0.8); // 暂停保句内进度

    engine.resume();
    expect(engine.snapshot().state).toBe('playing');
    backend.advanceTime(0.3);
    expect(engine.snapshot().currentOffset).toBeCloseTo(1.1); // 从暂停处继续

    engine.stop();
    expect(engine.snapshot().state).toBe('idle');
    expect(engine.snapshot().currentIndex).toBe(-1);
    expect(engine.snapshot().currentOffset).toBe(0);
  });

  it('暂停后变速：按音频实际时间换算，不按墙钟硬加', async () => {
    const { engine, backend, started } = harness('per-sentence');
    const q = makeQueue('b', 3);
    engine.setQueue('b', q);
    engine.playFrom(0);
    backend.completeLoad(q[0].src);
    await tick();
    backend.advanceTime(1.0); // 播到 1.0s（句长 2s）
    engine.pause();
    engine.setRate(2);
    // 变速只改速率：句内音频实际时间仍是 1.0s，不被墙钟推进
    expect(backend.current?.offset).toBeCloseTo(1.0);
    expect(backend.current?.rate).toBe(2);
    engine.resume();
    backend.advanceTime(0.5); // 0.5s × 2 = 1.0s 音频时间 → 正好到句尾
    // 首句播完，自动连播下一句（下一句还在解码 ⇒ 缓冲）
    expect(engine.snapshot().state).toBe('buffering');
    backend.completeLoad(q[1].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([q[0].id, q[1].id]);
    // 新句从 0 开始，速率保持 2
    expect(backend.current?.offset).toBe(0);
    expect(backend.current?.rate).toBe(2);
  });

  it('片段真的开始才切高亮：play 调用不等于开播', async () => {
    const { engine, backend, started } = harness('per-sentence');
    backend.autoStart = false; // 播放需要等后端确认
    const q = makeQueue('c', 2);
    engine.setQueue('c', q);
    engine.playFrom(0);
    backend.completeLoad(q[0].src);
    await tick();
    expect(backend.plays).toHaveLength(1); // 已要求播放
    expect(started).toHaveLength(0); // 但还没真的开始：不切高亮
    expect(engine.snapshot().state).toBe('buffering');
    backend.fireStarted(backend.plays[0].clip); // 真的开始发声
    expect(started).toEqual([q[0].id]);
    expect(engine.snapshot().state).toBe('playing');
  });

  it('缺文件：点明待办、停在该句，不当静音跳过；补齐后恢复', async () => {
    const { engine, backend, started, todos } = harness('per-sentence');
    const q = makeQueue('d', 3);
    backend.failSrcs.add(q[1].src); // 第 2 句缺文件
    engine.setQueue('d', q);
    engine.playFrom(0);
    backend.completeLoad(q[0].src);
    await tick();
    expect(todos).toEqual([q[1].id]); // 预取时发现缺片：点明待办
    expect(engine.snapshot().state).toBe('playing'); // 首句照播
    backend.advanceTime(5); // 首句播完
    await tick();
    // 推进到缺片句：重试仍缺 ⇒ 停在该句，不跳去第 3 句
    expect(engine.snapshot().state).toBe('idle');
    expect(engine.snapshot().currentIndex).toBe(1);
    expect(started).toEqual([q[0].id]); // 第 2、3 句都没开播
    // 缺片恢复：文件补齐后重试
    backend.failSrcs.delete(q[1].src);
    engine.retry(1);
    backend.completeLoad(q[1].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([q[0].id, q[1].id]);
  });

  it('队列播完：停止并回调，不自动推进', async () => {
    const { engine, backend, queueEnds } = harness('per-sentence');
    const q = makeQueue('e', 2);
    engine.setQueue('e', q);
    engine.playFrom(0);
    backend.completeLoad(q[0].src);
    backend.completeLoad(q[1].src);
    await tick();
    backend.advanceTime(5); // 首句完 → 连播次句
    expect(engine.snapshot().state).toBe('playing');
    backend.advanceTime(5); // 次句完 → 队列结束
    expect(engine.snapshot().state).toBe('idle');
    expect(queueEnds).toEqual([q[1].id]);
    expect(engine.snapshot().currentIndex).toBe(-1);
  });

  it('关闭时分清状态：缓冲中停止取消在途加载，就绪停止归零', async () => {
    const { engine, backend } = harness('per-sentence');
    const q = makeQueue('stopbuf', 3);
    engine.setQueue('sb', q);
    engine.playFrom(0);
    expect(engine.snapshot().state).toBe('buffering'); // 解码未完：等待中
    engine.stop(); // 缓冲中关闭
    expect(engine.snapshot().state).toBe('idle');
    expect(backend.aborted).toEqual(expect.arrayContaining([q[0].src, q[1].src]));
    backend.completeLoad(q[0].src); // 迟到的加载不得复活播放
    await tick();
    expect(engine.snapshot().state).toBe('idle');

    engine.playFrom(0); // 重新开播 → 暂停（就绪）→ 停止
    backend.completeLoad(q[0].src);
    await tick();
    backend.advanceTime(0.5);
    engine.pause();
    expect(engine.snapshot().state).toBe('ready');
    engine.stop();
    expect(engine.snapshot().state).toBe('idle');
    expect(engine.snapshot().currentOffset).toBe(0);
  });

  it('播放中途出错：点明待办并停止', async () => {
    const { engine, backend, todos } = harness('per-sentence');
    const q = makeQueue('f', 2);
    engine.setQueue('f', q);
    engine.playFrom(0);
    backend.completeLoad(q[0].src);
    await tick();
    backend.onError?.(backend.plays[0].clip);
    expect(engine.snapshot().state).toBe('idle');
    expect(todos).toEqual([q[0].id]);
  });
});

describe('跟读引擎：两种解码调度', () => {
  it('整章先解：起步等待全章，准备量=全章，之后跳句直接', async () => {
    const { engine, backend, started } = harness('whole-chapter');
    const q = makeQueue('g', 3);
    engine.setQueue('g', q);
    engine.playFrom(0);
    expect(engine.snapshot().inflightCount).toBe(3); // 全章都发起解码
    backend.completeLoad(q[0].src);
    await tick();
    // 起步等待：首句已解码也要等全章
    expect(engine.snapshot().state).toBe('buffering');
    expect(started).toHaveLength(0);
    backend.completeLoad(q[1].src);
    backend.completeLoad(q[2].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(engine.snapshot().preparedCount).toBe(3); // 准备量=全章（内存较多）
    // 跳句直接：不新解码、不缓冲
    engine.playFrom(2);
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([q[0].id, q[2].id]);
    expect(backend.pending.size).toBe(0);
  });

  it('按句预取：先听、准备量有界；远跳缓冲并取消在途预取', async () => {
    const { engine, backend, started } = harness('per-sentence', 1);
    const q = makeQueue('h', 5);
    engine.setQueue('h', q);
    engine.playFrom(0);
    expect(engine.snapshot().inflightCount).toBe(2); // 只备当前+1
    backend.completeLoad(q[0].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing'); // 先听：不必等全章
    // 远跳：预取未完的第 2 句被取消，改为缓冲目标窗口
    engine.playFrom(3);
    expect(backend.aborted).toContain(q[1].src);
    expect(engine.snapshot().state).toBe('buffering');
    expect(engine.snapshot().inflightCount).toBe(2); // 目标句 + 预取 1
    backend.completeLoad(q[3].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([q[0].id, q[3].id]);
    expect(engine.snapshot().preparedCount).toBeLessThanOrEqual(2); // 少解未听内容
  });

  it('两种调度的播放顺序相同（顺序与原文绑定相同）', async () => {
    const run = async (mode: ScheduleMode): Promise<string[]> => {
      const { engine, backend, started } = harness(mode, 1);
      const q = makeQueue(`same-${mode}`, 3);
      engine.setQueue('same', q);
      engine.playFrom(0);
      // 逐轮补齐新发起的解码并推进音频时间，直到三句都开播
      for (let i = 0; i < 8 && started.length < 3; i++) {
        for (const s of q) backend.completeLoad(s.src);
        await tick();
        backend.advanceTime(5);
        await tick();
      }
      return started;
    };
    const a = await run('whole-chapter');
    const b = await run('per-sentence');
    expect(a.map((id) => id.split('-').pop())).toEqual(b.map((id) => id.split('-').pop()));
    expect(a).toHaveLength(3);
  });
});

describe('跟读引擎：跳句换章与旧事件隔离（题面关键场景）', () => {
  it('三句：首句中途跳末句、随即换章；检查准备量与等待；旧结束事件不推进新队列', async () => {
    const { engine, backend, started, queueEnds } = harness('per-sentence', 1);
    const chA = makeQueue('A', 3);
    engine.setQueue('A', chA);
    engine.playFrom(0);
    backend.completeLoad(chA[0].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');

    backend.advanceTime(1.0); // 首句中途（句长 2s）
    engine.playFrom(2); // 跳末句
    expect(backend.aborted).toContain(chA[1].src); // 途中预取被取消
    expect(engine.snapshot().state).toBe('buffering'); // 末句未解码：等待
    expect(engine.snapshot().inflightCount).toBe(1);

    const chB = makeQueue('B', 2);
    engine.setQueue('B', chB); // 随即换章
    expect(engine.snapshot().state).toBe('idle');
    expect(engine.snapshot().preparedCount).toBe(0); // 旧章句片全部释放
    expect(backend.aborted).toContain(chA[2].src); // 旧章在途解码被取消

    engine.playFrom(0); // 新章从头听
    expect(engine.snapshot().state).toBe('buffering'); // 等待新章首句
    expect(engine.snapshot().inflightCount).toBe(2); // 准备量：首句 + 预取 1
    backend.completeLoad(chB[0].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(engine.snapshot().preparedCount).toBe(1);
    expect(engine.snapshot().currentIndex).toBe(0);

    // 旧结束事件绝不能推进新队列
    const staleClip = backend.plays.find((p) => p.clip !== backend.current?.clip)!.clip;
    backend.fireEnded(staleClip); // 旧章首句的迟到 ended
    await tick();
    expect(engine.snapshot().currentIndex).toBe(0); // 新队列原地不动
    expect(engine.snapshot().state).toBe('playing');
    expect(started).toEqual([chA[0].id, chB[0].id]); // 末句从未开播
    expect(queueEnds).toHaveLength(0);
  });

  it('迟到的旧队列加载结果被作废，不占用新章准备量', async () => {
    const { engine, backend } = harness('whole-chapter');
    const chA = makeQueue('C', 2);
    engine.setQueue('C', chA);
    engine.playFrom(0);
    // 不完成任何加载就换章：整章先解的在途请求被取消
    const chB = makeQueue('D', 2);
    engine.setQueue('D', chB);
    expect(backend.aborted).toEqual(expect.arrayContaining(chA.map((s) => s.src)));
    engine.playFrom(0);
    backend.completeLoad(chB[0].src);
    backend.completeLoad(chB[1].src);
    await tick();
    expect(engine.snapshot().state).toBe('playing');
    expect(engine.snapshot().preparedCount).toBe(2); // 只有新章的句片
  });
});
