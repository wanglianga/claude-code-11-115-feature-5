import { useEffect, useState } from 'react';
import { useReadalong } from '../hooks/useReadalong';
import { readalong } from '../state/readalongStore';
import type { PlayState } from '../engine/readalong';

const RATES = [0.75, 1, 1.25, 1.5, 2];

const STATE_LABEL: Record<PlayState, string> = {
  idle: '已停止',
  buffering: '缓冲中…',
  ready: '就绪（已暂停）',
  playing: '播放中',
};

/**
 * 句级跟读播放条：开始/暂停/续播、停止、选句状态、调速、解码调度。
 * 句内进度按音频实际时间显示（轮询后端 currentTime），不按墙钟推算。
 */
export function ReadalongBar() {
  const s = useReadalong();
  const [prog, setProg] = useState({ offset: 0, duration: 0 });

  useEffect(() => {
    if (s.state !== 'playing' && s.state !== 'ready') return;
    const t = setInterval(() => setProg(readalong.currentProgress()), 300);
    return () => clearInterval(t);
  }, [s.state]);

  if (!s.available) return null;

  const playing = s.state === 'playing';
  const offset = playing || s.state === 'ready' ? prog.offset : 0;
  const duration = playing || s.state === 'ready' ? prog.duration : 0;

  return (
    <div className="readalong-bar">
      <button
        className="primary"
        onClick={() => (playing ? readalong.pause() : readalong.listen())}
        disabled={s.state === 'buffering'}
        title={playing ? '暂停（保留句内进度）' : '从当前位置开始听 / 续播'}
      >
        {playing ? '⏸ 暂停' : s.state === 'ready' ? '▶ 续播' : '▶ 听书'}
      </button>
      <button
        onClick={() => readalong.stopPlayback()}
        disabled={s.state === 'idle'}
        title="停止（不自动翻页）"
      >
        ⏹ 停止
      </button>
      <span className={`ra-state ra-${s.state}`}>{STATE_LABEL[s.state]}</span>
      {(playing || s.state === 'ready') && duration > 0 && (
        <span className="ra-progress">
          {offset.toFixed(1)} / {duration.toFixed(1)} 秒
        </span>
      )}
      {s.state === 'buffering' && (
        <span className="ra-progress">
          已备 {s.preparedCount} 句{s.inflightCount > 0 ? ` · 解码中 ${s.inflightCount}` : ''}
        </span>
      )}
      <span className="sep" />
      <label className="ra-field">
        语速
        <select value={s.rate} onChange={(e) => readalong.setRate(Number(e.target.value))}>
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
      </label>
      <label className="ra-field" title="整章先解：起步等待、跳句直接；按句预取：先听、远跳缓冲">
        调度
        <select
          value={s.mode}
          onChange={(e) => readalong.setMode(e.target.value as 'whole-chapter' | 'per-sentence')}
        >
          <option value="per-sentence">按句预取</option>
          <option value="whole-chapter">整章先解</option>
        </select>
      </label>
    </div>
  );
}
