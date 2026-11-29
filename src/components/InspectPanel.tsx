import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';

/**
 * 检查面板：开放“行/页 ↔ 原文”对照。
 *  - 当前布局版本（排版参数、字体是否就绪、会话代数）
 *  - 当前页每一行的来源（段落号、码点区间）
 *  - 锚点所在段的原文
 *  - 全章页边界：哪些是正式（闭合）、哪些待定（未闭合/未排到）
 */
export function InspectPanel() {
  const s = useReader();
  const ch = s.chapter;
  const vp = store.viewportSize();
  const page = ch && s.currentPage >= 0 ? ch.pages[s.currentPage] : null;
  const pageLines = page && ch ? ch.lines.slice(page.lineStart, page.lineEnd) : [];
  const anchorText = store.paraText(s.position.para);

  return (
    <aside className="inspect">
      <h2>行页 / 原文检查</h2>
      <section>
        <h3>布局版本</h3>
        <dl className="kv">
          <dt>会话代数</dt>
          <dd>#{s.layoutGeneration}</dd>
          <dt>字体就绪</dt>
          <dd>{s.fontsReady ? '是（当前布局为正式版）' : '否（当前为暂定版）'}</dd>
          <dt>内容区</dt>
          <dd>
            {vp.width}×{vp.height}px
          </dd>
          <dt>字号 / 行距</dt>
          <dd>
            {s.settings.fontSize}px / {s.settings.lineHeight.toFixed(2)}×
          </dd>
          <dt>模式</dt>
          <dd>
            {s.fallbackReason
              ? `连续（不能分页：${s.fallbackReason}）`
              : s.forceContinuous
                ? '连续（手动）'
                : '分页'}
          </dd>
        </dl>
      </section>
      {ch && (
        <section>
          <h3>本章排版进度</h3>
          <dl className="kv">
            <dt>章</dt>
            <dd>
              #{ch.chapterIndex}（{store.chaptersInfo()[ch.chapterIndex]?.title ?? ''}）
            </dd>
            <dt>已排段</dt>
            <dd>
              {ch.preparedCount}/{ch.paraCount}
              {ch.complete ? '（章已排完）' : '（待排）'}
            </dd>
            <dt>页边界</dt>
            <dd>
              正式 {ch.closedPageCount} 页；含待定共 {ch.pages.length} 页
            </dd>
          </dl>
          {ch.pages.length > 0 && (
            <table className="lines">
              <thead>
                <tr>
                  <th>页</th>
                  <th>行区间</th>
                  <th>边界</th>
                </tr>
              </thead>
              <tbody>
                {ch.pages.map((p) => (
                  <tr key={p.index} className={p.index === s.currentPage ? 'cur' : ''}>
                    <td>{p.index + 1}</td>
                    <td>
                      [{p.lineStart}, {p.lineEnd})
                    </td>
                    <td>{p.index < ch.closedPageCount ? '正式' : ch.complete ? '正式' : '待定'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {page && (
        <section>
          <h3>当前页（第 {page.index + 1} 页）行 ↔ 原文</h3>
          <table className="lines">
            <thead>
              <tr>
                <th>#</th>
                <th>段</th>
                <th>码点区间</th>
                <th>行文本</th>
              </tr>
            </thead>
            <tbody>
              {pageLines.map((l, i) => (
                <tr key={i} className={l.para === s.position.para ? 'cur' : ''}>
                  <td>{page.lineStart + i}</td>
                  <td>{l.para}</td>
                  <td>
                    [{l.cpStart}, {l.cpEnd})
                  </td>
                  <td className="preview">{l.empty ? '（空段）' : l.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <section>
        <h3>锚点段原文（段 {s.position.para}，码点 {s.position.cp}）</h3>
        <pre className="raw">{anchorText || '（空段或缺失）'}</pre>
      </section>
    </aside>
  );
}
