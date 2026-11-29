import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';

const FONT_FAMILIES = [
  { label: '系统默认（无衬线）', value: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif' },
  { label: '衬线（宋体系）', value: '"Songti SC", "Noto Serif CJK SC", "SimSun", serif' },
  { label: '等宽', value: 'ui-monospace, "Sarasa Mono SC", monospace' },
];

export function SettingsPanel() {
  const s = useReader();
  const { fontSize, lineHeight, fontFamily } = s.settings;

  return (
    <div className="panel">
      <h2>排版设置</h2>
      <label className="field">
        <span>
          字号：<b>{fontSize}px</b>
        </span>
        <input
          type="range"
          min={14}
          max={28}
          step={1}
          value={fontSize}
          onChange={(e) => store.setFontSize(Number(e.target.value))}
        />
      </label>
      <label className="field">
        <span>
          行距：<b>{lineHeight.toFixed(2)}×</b>
        </span>
        <input
          type="range"
          min={1.3}
          max={2.2}
          step={0.05}
          value={lineHeight}
          onChange={(e) => store.setLineHeight(Number(e.target.value))}
        />
      </label>
      <label className="field">
        <span>字体</span>
        <select value={fontFamily} onChange={(e) => store.setFontFamily(e.target.value)}>
          {FONT_FAMILIES.map((f) => (
            <option key={f.label} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field checkbox">
        <input
          type="checkbox"
          checked={s.forceContinuous}
          onChange={(e) => store.setForceContinuous(e.target.checked)}
        />
        <span>强制连续阅读（不分页）</span>
      </label>
      <p className="hint">
        调整字号/行距/字体会立即使当前布局作废并重排；阅读位置按（段落号, 码点）锚定，
        重排后仍停在原来那句话，并短暂高亮同一文字。快速连续调整时，旧设置的异步排版结果会被丢弃。
      </p>
    </div>
  );
}
