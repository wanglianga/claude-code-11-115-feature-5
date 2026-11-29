import { useReader } from '../hooks/useReader';
import { useReadalong } from '../hooks/useReadalong';
import { store } from '../state/readerStore';
import { graphemeAt, sliceByCp } from '../engine/grapheme';
import { HEADING_SCALE } from '../engine/layout';
import type { Line } from '../types';

/** 渲染一行；若锚点落在本行，把锚点处的字素高亮为“同一文字” */
function LineContent({ line }: { line: Line }) {
  const s = useReader();
  const ra = useReadalong();
  if (line.empty) return <>&nbsp;</>;
  // 句级跟读：正在发声的句子整句高亮（片段真的开始才会设置 active）
  const act = ra.active;
  if (act && act.para === line.para) {
    const from = Math.max(line.cpStart, act.cpStart);
    const to = Math.min(line.cpEnd, act.cpEnd);
    if (from < to) {
      const text = store.paraText(line.para);
      return (
        <>
          {sliceByCp(text, line.cpStart, from)}
          <span className="sentence-active">{sliceByCp(text, from, to)}</span>
          {sliceByCp(text, to, line.cpEnd)}
        </>
      );
    }
  }
  const h = s.highlight;
  const inLine =
    h && h.para === line.para && (h.cp < line.cpEnd || (line.paraEnd && h.cp === line.cpEnd)) && h.cp >= line.cpStart;
  if (!inLine) return <>{line.text}</>;
  const text = store.paraText(line.para);
  const g = graphemeAt(text, h!.cp);
  if (!g) return <>{line.text}</>;
  const before = sliceByCp(text, line.cpStart, g.cpStart);
  const after = sliceByCp(text, g.cpEnd, line.cpEnd);
  return (
    <>
      {before}
      <mark key={h!.seq} className="anchor-flash">
        {g.text}
      </mark>
      {after}
    </>
  );
}

export function PagedView() {
  const s = useReader();
  const ch = s.chapter;
  if (!ch) return null;
  const page = ch.pages[s.currentPage];
  if (!page) {
    return <div className="boot">页尚未确定…</div>;
  }
  const lines = ch.lines.slice(page.lineStart, page.lineEnd);
  const { fontSize, fontFamily } = s.settings;
  const tentative = page.index >= ch.closedPageCount && !ch.complete;
  const vp = store.viewportSize();

  return (
    <>
      <div
        className={`page ${s.inspectMode ? 'inspect' : ''}`}
        style={{ width: vp.width, height: vp.height, fontFamily }}
      >
        {lines.map((line, i) => (
          <div
            key={page.lineStart + i}
            className={`line ${line.isHeading ? 'heading' : ''} ${line.empty ? 'empty' : ''}`}
            style={{
              height: line.height,
              lineHeight: `${line.height}px`,
              fontSize: line.isHeading ? fontSize * HEADING_SCALE : fontSize,
            }}
            title={
              s.inspectMode
                ? `段 ${line.para} · 码点 [${line.cpStart}, ${line.cpEnd}) · 高 ${line.height}px`
                : undefined
            }
          >
            <LineContent line={line} />
          </div>
        ))}
      </div>
      <div className="page-footer">
        <span>
          第 {page.index + 1} 页
          {ch.complete ? ` / 共 ${ch.pages.length} 页` : ` / 已排 ${ch.pages.length} 页（排版中…）`}
        </span>
        {tentative && <span className="tag">本页右边界待定</span>}
        {!ch.complete && (
          <span className="tag">
            已排 {ch.preparedCount}/{ch.paraCount} 段
          </span>
        )}
      </div>
    </>
  );
}
