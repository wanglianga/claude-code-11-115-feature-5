import { useEffect, useState } from 'react';
import { useReader } from './hooks/useReader';
import { store } from './state/readerStore';
import { TopBar } from './components/TopBar';
import { ReaderView } from './components/ReaderView';
import { StatusBar } from './components/StatusBar';
import { NoticeBar } from './components/NoticeBar';
import { TocPanel } from './components/TocPanel';
import { BookmarksPanel } from './components/BookmarksPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { ImportPanel } from './components/ImportPanel';
import { InspectPanel } from './components/InspectPanel';
import { ReadalongBar } from './components/ReadalongBar';
import { ReadalongPanel } from './components/ReadalongPanel';

export type DrawerTab = 'toc' | 'bookmarks' | 'settings' | 'import' | 'listen' | null;

export default function App() {
  const s = useReader();
  const [drawer, setDrawer] = useState<DrawerTab>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') store.nextPage();
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') store.prevPage();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (s.status === 'loading') {
    return <div className="boot">正在打开本地书库…</div>;
  }
  if (s.status === 'error') {
    return <div className="boot error">启动失败：{s.error}</div>;
  }

  const toggle = (tab: Exclude<DrawerTab, null>) =>
    setDrawer((d) => (d === tab ? null : tab));

  return (
    <div className="app">
      <TopBar drawer={drawer} onToggle={toggle} />
      <ReadalongBar />
      <div className="main">
        {drawer && (
          <aside className="drawer">
            {drawer === 'toc' && <TocPanel />}
            {drawer === 'bookmarks' && <BookmarksPanel />}
            {drawer === 'settings' && <SettingsPanel />}
            {drawer === 'import' && <ImportPanel />}
            {drawer === 'listen' && <ReadalongPanel />}
          </aside>
        )}
        <ReaderView />
        {s.inspectMode && <InspectPanel />}
      </div>
      <StatusBar />
      <NoticeBar />
    </div>
  );
}
