import { useEffect, useRef } from 'react';
import { useReader } from '../hooks/useReader';
import { store } from '../state/readerStore';
import { PagedView } from './PagedView';
import { ContinuousView } from './ContinuousView';
import { PreparingView } from './PreparingView';

/** 页脚高度（分页模式下为页码行预留，与 styles.css 中 .page-footer 对应） */
export const FOOTER_H = 34;

export function ReaderView() {
  const s = useReader();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      // 排版页高 = 可用高度 - 页脚；页高必须等于渲染盒高，分页才与显示一致
      store.setViewport(Math.floor(r.width), Math.floor(r.height) - FOOTER_H);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const continuous = s.forceContinuous || s.fallbackReason !== null;

  return (
    <div className={`reader ${continuous ? 'continuous' : ''}`}>
      {s.fallbackReason && (
        <div className="fallback-banner">
          当前不能分页：{s.fallbackReason}。已转为连续阅读；页码与翻页不可用，位置仍按段落号与码点记录。
        </div>
      )}
      {!s.fontsReady && <div className="fonts-banner">字体加载中，当前布局为暂定版，就绪后将自动重排…</div>}
      <div className="reader-body" ref={ref}>
        {continuous ? (
          <ContinuousView />
        ) : s.chapter === null ? (
          <div className="boot">等待视口…</div>
        ) : s.preparing || s.currentPage < 0 ? (
          <PreparingView />
        ) : (
          <PagedView />
        )}
      </div>
    </div>
  );
}
