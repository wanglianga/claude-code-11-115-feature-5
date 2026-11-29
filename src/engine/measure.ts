/**
 * 文本测量。排版引擎只依赖 Measurer 接口，浏览器里用 Canvas 实现，
 * 测试里注入假测量器，保证断行规则可确定性复现：
 * 同一份文本 + 同一套就绪字体 ⇒ 相同的断行结果。
 *
 * 注意：逐字素测量会忽略跨字素的字距微调（kerning），
 * 这是“绝不拆字素”与“结果可复现”之下的有意取舍。
 */

export interface Measurer {
  /** 测量单个显示字素的宽度 px；isHeading 用于标题字号 */
  measure(clusterText: string, isHeading: boolean): number;
}

export class CanvasMeasurer implements Measurer {
  private ctx: CanvasRenderingContext2D;
  private bodyFont: string;
  private headingFont: string;

  constructor(fontSize: number, fontFamily: string, headingScale = 1.4) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 canvas 2d 上下文进行文本测量');
    this.ctx = ctx;
    this.bodyFont = `${fontSize}px ${fontFamily}`;
    this.headingFont = `${Math.round(fontSize * headingScale * 100) / 100}px ${fontFamily}`;
  }

  measure(clusterText: string, isHeading: boolean): number {
    this.ctx.font = isHeading ? this.headingFont : this.bodyFont;
    return this.ctx.measureText(clusterText).width;
  }
}

/** 测试用假测量器：每个码点固定宽度（可用 widths 覆盖单个字素） */
export class FakeMeasurer implements Measurer {
  constructor(
    public unit = 10,
    public widths: Record<string, number> = {},
    public headingScale = 1.4,
  ) {}
  measure(t: string, isHeading: boolean): number {
    const base = this.widths[t] ?? this.unit * [...t].length;
    return isHeading ? base * this.headingScale : base;
  }
}
