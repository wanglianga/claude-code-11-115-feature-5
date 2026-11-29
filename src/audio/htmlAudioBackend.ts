/**
 * 浏览器音频后端：fetch 取回本地 WAV 句片（可取消）+ HTMLAudioElement 播放。
 *
 * 语义对应引擎要求：
 *  - load：fetch（AbortSignal 真取消）→ blob → objectURL → 等待 canplaythrough，
 *    此时浏览器已完成解码准备，duration 为音频实际时长；
 *  - 暂停：audio.pause() 冻结 currentTime（句内音频实际时间）；
 *  - 变速：playbackRate 只改速率，currentTime 不动 —— 不按墙钟硬加；
 *  - “真的开始”以 'playing' 事件为准，而不是 play() 调用；
 *  - release：暂停、卸载、回收 objectURL（整章先解的内存由此释放）。
 */

import type { AudioBackend, LoadedClip } from '../engine/readalong';

export class HtmlAudioBackend implements AudioBackend {
  private elements = new Map<LoadedClip, HTMLAudioElement>();
  private urls = new Map<LoadedClip, string>();
  private current: { clip: LoadedClip; el: HTMLAudioElement } | null = null;

  onStarted: ((clip: LoadedClip) => void) | null = null;
  onEnded: ((clip: LoadedClip) => void) | null = null;
  onError: ((clip: LoadedClip) => void) | null = null;

  async load(src: string, signal: AbortSignal): Promise<LoadedClip> {
    const res = await fetch(`/${src}`, { signal });
    if (!res.ok) throw new Error(`缺文件（HTTP ${res.status}）`);
    // SPA 回退会对缺失文件返回 200 + HTML：按缺文件处理，不喂给解码器
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('audio') && !type.includes('octet-stream')) {
      throw new Error(`缺文件（响应类型 ${type || '未知'} 不是音频）`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const el = new Audio();
    el.preload = 'auto';
    const clip: LoadedClip = { duration: 0 };
    try {
      await new Promise<void>((resolve, reject) => {
        const onReady = () => cleanup(resolve);
        const onErr = () => cleanup(() => reject(new Error('解码失败')));
        const onAbort = () =>
          cleanup(() => reject(new DOMException('已取消', 'AbortError')));
        const cleanup = (done: () => void) => {
          el.removeEventListener('canplaythrough', onReady);
          el.removeEventListener('error', onErr);
          signal.removeEventListener('abort', onAbort);
          done();
        };
        el.addEventListener('canplaythrough', onReady);
        el.addEventListener('error', onErr);
        signal.addEventListener('abort', onAbort);
        el.src = url;
      });
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
    clip.duration = el.duration;
    el.addEventListener('playing', () => {
      if (this.current?.clip === clip) this.onStarted?.(clip);
    });
    el.addEventListener('ended', () => this.onEnded?.(clip));
    el.addEventListener('error', () => this.onError?.(clip));
    this.elements.set(clip, el);
    this.urls.set(clip, url);
    return clip;
  }

  play(clip: LoadedClip, offset: number, rate: number): void {
    this.stopCurrent();
    const el = this.elements.get(clip);
    if (!el) return;
    this.current = { clip, el };
    el.playbackRate = rate;
    el.currentTime = Math.min(Math.max(0, offset), Math.max(0, clip.duration - 0.05));
    void el.play(); // 是否真的开始，以 'playing' 事件为准
  }

  resume(): void {
    if (!this.current) return;
    void this.current.el.play();
  }

  pause(): void {
    this.current?.el.pause(); // currentTime 冻结：句内进度保留
  }

  stop(): void {
    this.stopCurrent();
  }

  private stopCurrent(): void {
    if (!this.current) return;
    this.current.el.pause();
    this.current = null;
  }

  setRate(rate: number): void {
    if (this.current) this.current.el.playbackRate = rate; // 不动 currentTime
  }

  currentTime(): number {
    return this.current?.el.currentTime ?? 0;
  }

  release(clip: LoadedClip): void {
    const el = this.elements.get(clip);
    if (el) {
      if (this.current?.clip === clip) this.current = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
      this.elements.delete(clip);
    }
    const url = this.urls.get(clip);
    if (url) {
      URL.revokeObjectURL(url);
      this.urls.delete(clip);
    }
  }
}
