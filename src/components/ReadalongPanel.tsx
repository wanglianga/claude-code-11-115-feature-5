import { useReader } from '../hooks/useReader';
import { useReadalong } from '../hooks/useReadalong';
import { readalong, type SentenceView } from '../state/readalongStore';

function Row({ s, active, current }: { s: SentenceView; active: boolean; current: boolean }) {
  const onClick = () => {
    if (s.mark === 'todo') readalong.retrySentence(s.id); // 缺片恢复：重试
    else readalong.selectSentence(s.id);
  };
  return (
    <li>
      <button
        className={`ra-sentence ${active ? 'active' : ''} ${s.mark !== 'ok' ? 'marked' : ''}`}
        onClick={onClick}
        disabled={s.mark === 'rejected'}
        title={
          s.mark === 'rejected'
            ? `${s.reason ?? '对应文本已无'}：已拒播（资料保留，不亮邻句）`
            : s.mark === 'todo'
              ? `缺文件或解码失败：${s.reason ?? ''}。点击重试`
              : '从这句开始听'
        }
      >
        <span className="ra-idx">{s.index + 1}</span>
        <span className="ra-text">{s.text}</span>
        {s.mark === 'todo' && <span className="tag warn">待办·点按重试</span>}
        {s.mark === 'rejected' && <span className="tag warn">已拒播</span>}
        {current && s.mark === 'ok' && <span className="tag">当前</span>}
      </button>
    </li>
  );
}

/**
 * 听书面板：当前章句子清单（含待办/被拒标记），点句即跳播。
 * 两种解码调度的句子顺序与原文绑定完全相同。
 */
export function ReadalongPanel() {
  const r = useReader();
  const s = useReadalong();

  if (s.loading) {
    return (
      <div className="panel">
        <h2>听书</h2>
        <p className="hint">正在载入语音清单…</p>
      </div>
    );
  }
  if (!s.available) {
    return (
      <div className="panel">
        <h2>听书</h2>
        <p className="hint">
          本书没有语音清单。句级跟读使用本地 WAV 句片与稳定原文范围（段落号 +
          码点区间），不接外部语音；为图书放置 audio/&lt;图书id&gt;/manifest.json
          及对应 WAV 即可启用。
        </p>
      </div>
    );
  }

  const rows = readalong.sentencesOfChapter(r.chapterIndex);
  const orphans = readalong.rejectedOrphans();
  const todo = rows.filter((x) => x.mark === 'todo').length;
  const rejected = rows.filter((x) => x.mark === 'rejected').length;

  return (
    <div className="panel">
      <h2>听书 · 本章句子</h2>
      <p className="hint">
        可播 {rows.length - todo - rejected} 句
        {todo > 0 ? ` · 待办 ${todo}` : ''}
        {rejected > 0 ? ` · 已拒播 ${rejected}（原文缺失/已变，资料保留）` : ''}
        。调度：{s.mode === 'whole-chapter' ? '整章先解（起步等待，跳句直接）' : '按句预取（先听，远跳缓冲）'}
        ；已备 {s.preparedCount} 句。
      </p>
      {rows.length === 0 && <p className="hint">本章没有句子。</p>}
      <ul className="ra-list">
        {rows.map((x) => (
          <Row key={x.id} s={x} active={s.active?.id === x.id} current={s.currentId === x.id} />
        ))}
      </ul>
      {orphans.length > 0 && (
        <>
          <h2>原文已失效（{orphans.length}）</h2>
          <p className="hint">以下句子的对应文本在当前版本已无，已拒播；资料保留，不亮邻句。</p>
          <ul className="ra-list">
            {orphans.map((x) => (
              <Row key={x.id} s={x} active={false} current={false} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
