import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';

export function BookmarksPanel() {
  const s = useReader();
  if (!s.book) return null;
  const currentEdition = s.book.edition;

  return (
    <div className="panel">
      <h2>书签</h2>
      <button className="primary" onClick={() => void store.addBookmark()}>
        在当前位置加书签（段 {s.position.para} · 码点 {s.position.cp}）
      </button>
      {s.bookmarks.length === 0 && <p className="hint">还没有书签。</p>}
      <ul className="bookmarks">
        {s.bookmarks.map((bm) => {
          const missing = !store.hasPara(bm.para);
          const oldEdition = bm.edition !== currentEdition;
          return (
            <li key={bm.id} className="bookmark">
              <div className="bm-excerpt" title={bm.excerpt}>
                {bm.excerpt || '（空段）'}
              </div>
              <div className="bm-meta">
                <span>
                  段 {bm.para} · 码点 {bm.cp}
                </span>
                <span className={`tag ${oldEdition ? 'warn' : ''}`}>版本 {bm.edition}</span>
                {missing && <span className="tag warn">当前版本缺失，无法定位</span>}
              </div>
              <div className="bm-actions">
                <button disabled={missing} onClick={() => store.jumpBookmark(bm)}>
                  跳转
                </button>
                <button onClick={() => void store.removeBookmark(bm.id)}>删除</button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        书签按（段落号, 码点）定位并记录创建时的版本；替换图书后旧书签保留，
        段落在新版缺失时如实提示无法定位，不会挂到同名标题上。
      </p>
    </div>
  );
}
