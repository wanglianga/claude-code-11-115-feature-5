import { useReader } from '../hooks/useReader';

export function NoticeBar() {
  const s = useReader();
  if (s.notices.length === 0) return null;
  return (
    <div className="notices">
      {s.notices.map((n) => (
        <div key={n.id} className={`notice ${n.kind}`}>
          {n.text}
        </div>
      ))}
    </div>
  );
}
