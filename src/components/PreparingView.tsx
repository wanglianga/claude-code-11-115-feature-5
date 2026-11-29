import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';
import { HEADING_SCALE } from '../engine/layout';

/**
 * 目标页尚未排出时的过渡视图：
 * 先显示锚点周围的连续片段（先读起来），
 * 正式页边界须从章首排到目标后才确定，随后自动切回分页。
 */
export function PreparingView() {
  const s = useReader();
  const paras = store.chapterParagraphs(s.chapterIndex);
  const idx = paras.findIndex((p) => p.n === s.position.para);
  const from = Math.max(0, (idx < 0 ? 0 : idx) - 2);
  const to = Math.min(paras.length, (idx < 0 ? 0 : idx) + 12);
  const fragment = paras.slice(from, to);
  const ch = s.chapter;
  const { fontSize, lineHeight, fontFamily } = s.settings;

  return (
    <div className="preparing">
      <div className="preparing-badge">
        正在排版（第 {ch?.preparedCount ?? 0}/{ch?.paraCount ?? '?'} 段）…
        正式页边界须从章首排到目标位置才确定；以下是锚点附近的连续片段，可以先读。
      </div>
      <div className="continuous-body fragment" style={{ fontSize, lineHeight, fontFamily }}>
        {fragment.map((p) => (
          <div
            key={p.n}
            className={`c-para ${p.type === 'heading' ? 'c-heading' : ''} ${
              p.n === s.position.para ? 'c-anchor' : ''
            }`}
            style={p.type === 'heading' ? { fontSize: fontSize * HEADING_SCALE } : undefined}
          >
            {p.text === '' ? ' ' : p.text}
          </div>
        ))}
      </div>
    </div>
  );
}
