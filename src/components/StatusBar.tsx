import { useReader } from '../hooks/useReader';
import { useReadalong } from '../hooks/useReadalong';
import { store } from '../state/readerStore';

export function StatusBar() {
  const s = useReader();
  const ra = useReadalong();
  const ch = s.chapter;
  const cpLen = store.paraCpLength(s.position.para);
  const continuous = s.forceContinuous || s.fallbackReason !== null;

  return (
    <footer className="statusbar">
      <span>
        段 {s.position.para} · 码点 {s.position.cp}/{cpLen}
      </span>
      <span>章 #{s.chapterIndex + 1}</span>
      {!continuous && ch && s.currentPage >= 0 && (
        <span>
          页 {s.currentPage + 1}
          {ch.complete ? `/${ch.pages.length}` : '/…（排版中）'}
        </span>
      )}
      {continuous && <span className="tag">连续模式</span>}
      {s.preparing && <span className="tag warn">排版中…</span>}
      {!s.fontsReady && <span className="tag warn">字体未就绪</span>}
      {ra.available && ra.state === 'playing' && (
        <span className="tag ra-on">跟读中 {ra.rate}×</span>
      )}
      {ra.available && ra.state === 'buffering' && <span className="tag warn">跟读缓冲中…</span>}
      {ra.available && ra.state === 'ready' && <span className="tag">跟读就绪</span>}
      <span className="spacer" />
      <span>全书进度 {(s.progress * 100).toFixed(1)}%</span>
    </footer>
  );
}
