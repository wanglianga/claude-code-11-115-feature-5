import { useRef } from 'react';
import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';

export function ImportPanel() {
  const s = useReader();
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (f: File) => {
    try {
      const text = await f.text();
      await store.importBookJson(JSON.parse(text));
    } catch (e) {
      store.notify(`读取文件失败：${e instanceof Error ? e.message : String(e)}`, 'warn');
    }
  };

  return (
    <div className="panel">
      <h2>导入 / 替换图书</h2>
      {s.book && (
        <p className="current-book">
          当前：《{s.book.title}》 · 版本 {s.book.edition} · {s.book.paragraphs.length} 段
        </p>
      )}
      {s.booksMeta.length > 1 && (
        <ul className="book-list">
          {s.booksMeta.map((b) => (
            <li key={b.id}>
              <span>
                {b.title} · {b.edition}
              </span>
              <button disabled={b.id === s.book?.id} onClick={() => void store.openBook(b.id)}>
                {b.id === s.book?.id ? '当前' : '打开'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void onFile(f);
          e.target.value = '';
        }}
      />
      <div className="import-samples">
        <button onClick={() => void store.importSample('/books/sample-book.json')}>
          载入示例 v1
        </button>
        <button onClick={() => void store.importSample('/books/sample-book-v2.json')}>
          载入示例 v2（删段落版）
        </button>
      </div>
      <p className="hint">
        图书 JSON 格式：{'{'}id, title, edition, paragraphs: [{'{'}n, type, level?, text{'}'}],
        toc: [{'{'}title, para{'}'}]{'}'}。n 为跨版本稳定段落号。
        同 id 不同 edition 视为替换：旧书签按原版本保留；位置/书签指向的段落在新版缺失时，
        会明确提示无法定位，不会挂到同名标题。
      </p>
    </div>
  );
}
