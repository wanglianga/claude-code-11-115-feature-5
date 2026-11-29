import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';
import type { DrawerTab } from '../App';

export function TopBar({
  drawer,
  onToggle,
}: {
  drawer: DrawerTab;
  onToggle: (tab: Exclude<DrawerTab, null>) => void;
}) {
  const s = useReader();
  const continuous = s.forceContinuous || s.fallbackReason !== null;

  return (
    <header className="topbar">
      <div className="book-title" title={s.book ? `${s.book.title}（${s.book.edition}）` : ''}>
        {s.book ? `${s.book.title} · ${s.book.edition}` : '本地电子书阅读器'}
      </div>
      <nav className="top-actions">
        <button className={drawer === 'toc' ? 'active' : ''} onClick={() => onToggle('toc')}>
          目录
        </button>
        <button
          className={drawer === 'listen' ? 'active' : ''}
          onClick={() => onToggle('listen')}
          title="句级跟读：本地 WAV 句片"
        >
          听书
        </button>
        <button
          className={drawer === 'bookmarks' ? 'active' : ''}
          onClick={() => onToggle('bookmarks')}
        >
          书签
        </button>
        <button onClick={() => void store.addBookmark()} title="在当前位置加书签">
          ＋书签
        </button>
        <span className="sep" />
        <button onClick={() => store.prevPage()} disabled={continuous} title="上一页（←）">
          ◀
        </button>
        <button onClick={() => store.nextPage()} disabled={continuous} title="下一页（→）">
          ▶
        </button>
        <button
          onClick={() => store.goToChapterStart(s.chapterIndex)}
          disabled={continuous}
          title="跳到本章开头"
        >
          章首
        </button>
        <button
          onClick={() => store.goToChapterEnd(s.chapterIndex)}
          disabled={continuous}
          title="跳到本章末尾（未排出须等）"
        >
          章末
        </button>
        <span className="sep" />
        <button className={drawer === 'settings' ? 'active' : ''} onClick={() => onToggle('settings')}>
          设置
        </button>
        <button className={drawer === 'import' ? 'active' : ''} onClick={() => onToggle('import')}>
          导入
        </button>
        <button
          className={s.inspectMode ? 'active' : ''}
          onClick={() => store.toggleInspect()}
          title="行/页与原文对照检查"
        >
          检查
        </button>
      </nav>
    </header>
  );
}
