import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';

export function TocPanel() {
  const s = useReader();
  if (!s.book) return null;
  const chapters = store.chaptersInfo();
  // 目录项 → 章下标（按段落号所属章）
  const chapterOfTocPara = (para: number) => {
    for (const c of chapters) {
      const paras = store.chapterParagraphs(c.index);
      if (paras.some((p) => p.n === para)) return c.index;
    }
    return -1;
  };

  return (
    <div className="panel">
      <h2>目录</h2>
      <ul className="toc">
        {s.book.toc.map((t, i) => {
          const chIdx = chapterOfTocPara(t.para);
          const active = chIdx === s.chapterIndex;
          return (
            <li key={i}>
              <button
                className={active ? 'toc-item active' : 'toc-item'}
                onClick={() => store.goToToc(t.para)}
                title={`段落 ${t.para}`}
              >
                {t.title}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hint">目录跳转到稳定段落号；目标页未排出时会先显示连续片段，正式页边界确定后自动定位。</p>
    </div>
  );
}
