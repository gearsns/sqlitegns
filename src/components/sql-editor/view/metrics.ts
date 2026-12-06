// 文字幅の測定。タブストップの計算と、行の最大幅の見積もりを担当する。
import { FONT } from './theme';

/**
 * 注意: ctx.font が設定された状態で使うこと。
 * キャンバスをリサイズすると font がリセットされるので、Renderer が描画のたびに設定し直す。
 */
export class Metrics {
  /** 半角1文字の幅 / 全角1文字の幅 */
  readonly charWidth: number;
  readonly wideCharWidth: number;
  /** タブ幅(桁数) */
  tabSize = 4;

  constructor(private ctx: CanvasRenderingContext2D) {
    ctx.font = FONT;
    this.charWidth = ctx.measureText('M').width;
    this.wideCharWidth = Math.max(this.charWidth, ctx.measureText('あ').width);
  }

  /** 行頭から x の位置にあるタブが進む幅。次のタブストップ(tabSize 桁の倍数)まで進む */
  tabAdvance(x: number): number {
    const tabStop = this.charWidth * this.tabSize;
    const nextTabStop = (Math.floor(x / tabStop + 1e-9) + 1) * tabStop; // 1e-9 は浮動小数点の誤差よけ
    return nextTabStop - x;
  }

  /** 文字列 text の幅。startX は text の開始位置(行頭からの距離)で、タブの揃え位置の計算に使う */
  width(text: string, startX = 0): number {
    if (!text.includes('\t')) return this.ctx.measureText(text).width;

    let x = startX;
    text.split('\t').forEach((part, index) => {
      if (index > 0) x += this.tabAdvance(x); // 区切りのタブ
      x += this.ctx.measureText(part).width;
    });
    return x - startX;
  }

  /** 行の幅の見積もり(実測より小さくならない)。全角は広く、タブは tabSize 桁ぶん */
  estimate(text: string): number {
    if (!text.length) return 0;

    // 半角英数字だけの行(ほとんどの行)は数えるまでもない
    const hasWideCharOrTab = /[^\x00-\x7f]|\t/.test(text);
    const wideChars = hasWideCharOrTab ? (text.match(/[^\x00-\x7f]/g) || []).length : 0;
    const tabs = hasWideCharOrTab ? text.split('\t').length - 1 : 0;

    const narrowChars = text.length - wideChars;
    const tabExtraColumns = (this.tabSize - 1) * tabs; // タブ自身の1桁に足す分
    return (narrowChars + tabExtraColumns) * this.charWidth + wideChars * this.wideCharWidth;
  }

  /** 全行の最大幅。見積もりが最大の行だけ実測する(全行を測ると大きな文書で重い) */
  maxWidth(lines: string[]): number {
    let bestEstimate = 0;
    let longestLine = '';
    for (const line of lines) {
      const estimated = this.estimate(line);
      if (estimated > bestEstimate) {
        bestEstimate = estimated;
        longestLine = line;
      }
    }
    return longestLine ? Math.max(bestEstimate, this.width(longestLine)) : 0;
  }
}
