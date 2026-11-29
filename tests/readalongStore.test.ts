// @vitest-environment jsdom
/**
 * 句级跟读 store 集成：清单载入与原文校验、跟读联动（文字跟句子走）、
 * 停止不自动翻页、换版拒句（保资料、不亮邻句）、缺片待办与恢复。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { ReaderStore } from '../src/state/readerStore';
import { ReadalongStore, type AudioManifest } from '../src/state/readalongStore';
import type { AudioBackend, LoadedClip } from '../src/engine/readalong';
import { FakeMeasurer } from '../src/engine/measure';
import v1Json from '../public/books/sample-book.json';
import v2Json from '../public/books/sample-book-v2.json';
import manifestJson from '../public/audio/demo-shan-hai/manifest.json';

const v1 = JSON.parse(JSON.stringify(v1Json));
const v2 = JSON.parse(JSON.stringify(v2Json));
const manifest: AudioManifest = JSON.parse(JSON.stringify(manifestJson));

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      json: async () => (String(url).includes('v2') ? v2 : v1),
    })),
  );
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (cond: () => boolean, what: string, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`超时等待：${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** 自动完成解码的假后端（可指定缺文件） */
class MiniBackend implements AudioBackend {
  failSrcs = new Set<string>();
  loaded: string[] = [];
  current: { clip: LoadedClip; offset: number; rate: number } | null = null;
  onStarted: ((clip: LoadedClip) => void) | null = null;
  onEnded: ((clip: LoadedClip) => void) | null = null;
  onError: ((clip: LoadedClip) => void) | null = null;

  async load(src: string, signal: AbortSignal): Promise<LoadedClip> {
    if (this.failSrcs.has(src)) throw new Error('缺文件（HTTP 404）');
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    this.loaded.push(src);
    return { duration: 2 };
  }
  play(clip: LoadedClip, offset: number, rate: number): void {
    this.current = { clip, offset, rate };
    this.onStarted?.(clip);
  }
  resume(): void {
    if (this.current) this.onStarted?.(this.current.clip);
  }
  pause(): void {}
  stop(): void {
    this.current = null;
  }
  setRate(rate: number): void {
    if (this.current) this.current.rate = rate;
  }
  currentTime(): number {
    return this.current?.offset ?? 0;
  }
  release(): void {}
  fireEnded(): void {
    if (this.current) this.onEnded?.(this.current.clip);
  }
}

const sentOf = (para: number, cpStart: number) =>
  manifest.sentences.find((s) => s.para === para && s.cpStart === cpStart)!;

/** 清单中某句的下一句 */
const nextSent = (s: (typeof manifest.sentences)[number]) =>
  manifest.sentences[manifest.sentences.indexOf(s) + 1];

describe('句级跟读 store 集成', () => {
  const reader = new ReaderStore();
  reader.measurerFactory = () => new FakeMeasurer(9);
  const backend = new MiniBackend();
  const ra = new ReadalongStore({
    backend,
    fetchManifest: async () => manifest,
  });

  it('初始化：清单载入，48 句全部通过原文校验', async () => {
    ra.attach(reader);
    await reader.init();
    reader.setViewport(600, 700);
    await until(() => ra.state.available, '清单载入');
    expect(reader.state.book?.edition).toBe('v1');
    const all = [0, 1, 2, 3, 4].flatMap((c) => ra.sentencesOfChapter(c));
    expect(all).toHaveLength(48);
    expect(all.every((s) => s.mark === 'ok')).toBe(true);
    expect(ra.sentencesOfChapter(0)).toHaveLength(3); // 卷首：段1两句 + 段2一句
  });

  it('开始听书：片段真的开始才切高亮，文字跟发声的句子走', async () => {
    reader.goToAnchor({ para: 1, cp: 0 });
    ra.listen();
    await until(() => ra.state.state === 'playing', '开播');
    const s1 = sentOf(1, 0);
    const s2 = nextSent(s1);
    expect(ra.state.active).toMatchObject({ id: s1.id, para: 1, cpStart: 0 });
    expect(reader.state.position).toEqual({ para: 1, cp: 0 });
    // 首句播完 → 连播第二句：高亮与阅读位置一起跟进
    backend.fireEnded();
    await until(() => ra.state.active?.id === s2.id, '跟进第二句');
    expect(reader.state.position).toEqual({ para: s2.para, cp: s2.cpStart });
  });

  it('停止后不自动翻页：位置留在原句，高亮清除', async () => {
    const posBefore = { ...reader.state.position };
    ra.stopPlayback();
    await tick();
    expect(ra.state.state).toBe('idle');
    expect(ra.state.active).toBeNull();
    expect(reader.state.position).toEqual(posBefore); // 不因停止而翻页/跳句
  });

  it('选句：跳到另一章的句子，队列随之切换', async () => {
    const target = manifest.sentences.find((s) => s.para === 7)!; // 第二章标题句
    ra.selectSentence(target.id);
    await until(() => ra.state.state === 'playing', '选句开播');
    expect(ra.state.queueChapter).toBe(2);
    expect(ra.state.active).toMatchObject({ id: target.id, para: 7 });
    expect(reader.state.position).toEqual({ para: 7, cp: 0 });
    ra.stopPlayback();
  });

  it('替换 v2：对应文本已无的句被拒（保资料、不亮邻句）', async () => {
    await reader.importBookJson(v2);
    await until(
      () => ra.rejectedOrphans().some((s) => s.para === 15),
      '换版后重新校验',
    );
    // 段 15 在 v2 被删：对应文本已无 ⇒ 拒该句（整段缺失，列入失效节）
    const gone = sentOf(15, 0);
    const goneView = ra.rejectedOrphans().find((s) => s.id === gone.id)!;
    expect(goneView.mark).toBe('rejected');
    expect(goneView.reason).toContain('对应文本已无');
    // 段 4 在 v2 改了文字：原文已变 ⇒ 拒该句（段仍在，列在本章）
    const edited = ra.sentencesOfChapter(1).filter((s) => s.para === 4);
    expect(edited.length).toBeGreaterThan(0);
    expect(edited.every((s) => s.mark === 'rejected')).toBe(true);
    // 保资料：句子总数不变，仍全部可查
    expect(ra.allSentences()).toHaveLength(48);
    // 不亮邻句：点被拒句 ⇒ 拒播，不高亮任何句
    ra.selectSentence(gone.id);
    await tick();
    expect(ra.state.state).toBe('idle');
    expect(ra.state.active).toBeNull();
    expect(reader.state.notices.some((n) => n.text.includes('拒播'))).toBe(true);
    // 未受影响的句仍可播
    const ok = sentOf(1, 0);
    ra.selectSentence(ok.id);
    await until(() => ra.state.state === 'playing', '有效句可播');
    expect(ra.state.active?.id).toBe(ok.id);
    ra.stopPlayback();
  });

  it('缺文件：点明待办不跳过；补齐后重试恢复', async () => {
    const target = sentOf(8, 0); // 第二章段 8 首句（句片未缓存，必走真实加载）
    backend.failSrcs.add(target.src);
    ra.selectSentence(target.id);
    await until(() => ra.state.state === 'idle', '缺片停下');
    const view = ra.sentencesOfChapter(2).find((s) => s.id === target.id)!;
    expect(view.mark).toBe('todo');
    expect(view.reason).toContain('缺文件');
    expect(ra.state.active).toBeNull(); // 没开播：无高亮
    expect(reader.state.notices.some((n) => n.text.includes('待办'))).toBe(true);
    // 缺片恢复：文件补齐后重试
    backend.failSrcs.delete(target.src);
    ra.retrySentence(target.id);
    await until(() => ra.state.state === 'playing', '重试开播');
    expect(ra.state.active?.id).toBe(target.id);
    expect(ra.sentencesOfChapter(2).find((s) => s.id === target.id)!.mark).toBe('ok');
    ra.stopPlayback();
  });
});
