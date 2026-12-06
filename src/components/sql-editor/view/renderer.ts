// Canvas への描画。表示されている行だけを描く(巨大な文書でも描画量は画面サイズで決まる)。
import { matchesInLine } from '../core/search';
import { orderPositions, isSamePos } from '../core/pos';
import { tokenize, type LineStates, type NameLookup } from '../core/tokenizer';
import type { Pos } from '../core/types';
import type { Metrics } from './metrics';
import { FONT, type Palette } from './theme';

export const LINE_HEIGHT = 20;
/** 行番号欄の幅 */
export const GUTTER = 56;

/** 描画に必要な状態(エディタの内部状態のスナップショット) */
export interface RenderState {
  lines: string[];
  states: LineStates;
  names: NameLookup;
  cursor: Pos;
  anchor: Pos;
  /** IME で変換中の未確定文字列(なければ '') */
  composition: string;
  scrollTop: number;
  scrollLeft: number;
  /** 表示領域の大きさ */
  width: number;
  height: number;
  focused: boolean;
  caretOn: boolean;
  showWhitespace: boolean;
  /** 検索のハイライト(なければ null) */
  findRegex: RegExp | null;
  palette: Palette;
}

/** 空白の可視化: 点の大きさ、タブ矢印の余白と矢じりの大きさ(px) */
const DOT_SIZE = 2;
const ARROW_MARGIN = 3;
const ARROW_HEAD = 3;

export class Renderer {
  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: CanvasRenderingContext2D,
    private metrics: Metrics,
  ) {}

  /** 描画して、表示中の行の実測幅の最大値を返す(スクロール幅の補正に使う) */
  paint(state: RenderState): number {
    const { ctx } = this;
    const { palette, width, height, scrollTop } = state;

    this.fitCanvas(width, height);
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, width, height);

    const originX = GUTTER - state.scrollLeft; // 行頭(桁0)の画面上の x
    const firstLine = Math.floor(scrollTop / LINE_HEIGHT);
    const lastLine = Math.min(state.lines.length - 1, Math.ceil((scrollTop + height) / LINE_HEIGHT));

    // 本文は行番号欄にはみ出さないよう、クリップして描く
    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER, 0, width - GUTTER, height);
    ctx.clip();

    let widest = 0;
    for (let lineIndex = firstLine; lineIndex <= lastLine; lineIndex++) {
      const lineTop = lineIndex * LINE_HEIGHT - scrollTop;
      widest = Math.max(widest, this.drawLine(state, lineIndex, lineTop, originX));
    }
    if (state.focused && state.caretOn) this.drawCaret(state, scrollTop, originX);
    ctx.restore();

    this.drawGutter(state, firstLine, lastLine, scrollTop);
    return widest;
  }

  /** デバイスピクセル比に合わせてキャンバスの大きさを整える(リサイズでフォントがリセットされるので毎回設定する) */
  private fitCanvas(width: number, height: number) {
    const { canvas, ctx } = this;
    const pixelRatio = devicePixelRatio || 1;
    const pixelWidth = Math.round(width * pixelRatio);
    const pixelHeight = Math.round(height * pixelRatio);

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
    }
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
  }

  // ----- 1行 -----

  /** 1行を描く(背景 → 検索ハイライト → 選択 → 文字 → IME の下線)。実測した行の幅を返す */
  private drawLine(state: RenderState, lineIndex: number, lineTop: number, originX: number): number {
    const lineText = state.lines[lineIndex];

    // IME で変換中の文字は、カーソル位置に差し込んだ状態で描く
    const composition = lineIndex === state.cursor.line ? state.composition : '';
    const displayText = composition
      ? lineText.slice(0, state.cursor.column) + composition + lineText.slice(state.cursor.column)
      : lineText;

    this.drawCurrentLineBackground(state, lineIndex, lineTop);
    this.drawFindHighlights(state, lineText, lineTop, originX);
    this.drawSelection(state, lineIndex, displayText, lineTop, originX);
    const lineWidth = this.drawTokens(state, lineIndex, displayText, lineTop, originX);
    if (composition) this.drawCompositionUnderline(state, composition, displayText, lineTop, originX);
    return lineWidth;
  }

  /** カーソルのある行の背景(選択中は出さない) */
  private drawCurrentLineBackground(state: RenderState, lineIndex: number, lineTop: number) {
    const hasSelection = !isSamePos(state.anchor, state.cursor);
    if (hasSelection || lineIndex !== state.cursor.line) return;

    this.ctx.fillStyle = state.palette.currentLine;
    this.ctx.fillRect(GUTTER, lineTop, state.width - GUTTER, LINE_HEIGHT);
  }

  private drawFindHighlights(state: RenderState, lineText: string, lineTop: number, originX: number) {
    if (!state.findRegex) return;
    const { ctx, metrics } = this;

    for (const [matchStart, matchEnd] of matchesInLine(lineText, state.findRegex)) {
      const left = metrics.width(lineText.slice(0, matchStart));
      const right = metrics.width(lineText.slice(0, matchEnd));
      ctx.fillStyle = state.palette.findHighlight;
      ctx.fillRect(originX + left, lineTop + 1, right - left, LINE_HEIGHT - 2);
    }
  }

  private drawSelection(state: RenderState, lineIndex: number, displayText: string, lineTop: number, originX: number) {
    const [selStart, selEnd] = orderPositions(state.anchor, state.cursor);
    const hasSelection = !isSamePos(selStart, selEnd);
    if (!hasSelection || lineIndex < selStart.line || lineIndex > selEnd.line) return;
    const { ctx, metrics } = this;

    // 選択の途中の行は行頭から、最後の行以外は行末(+改行ぶん半角1文字)まで塗る
    const left = lineIndex === selStart.line
      ? metrics.width(displayText.slice(0, selStart.column))
      : 0;
    const right = lineIndex === selEnd.line
      ? metrics.width(displayText.slice(0, selEnd.column))
      : metrics.width(displayText) + metrics.charWidth;

    ctx.fillStyle = state.palette.selection;
    ctx.fillRect(originX + left, lineTop, right - left, LINE_HEIGHT);
  }

  /** 色分けした文字(と空白の可視化)を描いて、行の実測幅を返す */
  private drawTokens(state: RenderState, lineIndex: number, displayText: string, lineTop: number, originX: number): number {
    const { ctx, metrics } = this;
    const textY = lineTop + LINE_HEIGHT / 2 + 1;

    let x = originX;
    for (const token of tokenize(displayText, state.states.at(lineIndex), state.names)) {
      const tokenText = displayText.slice(token.start, token.end);
      const offsetInLine = x - originX; // タブの揃え位置の計算に使う
      const tokenWidth = metrics.width(tokenText, offsetInLine);

      const isVisible = x + tokenWidth > GUTTER && x < state.width; // 見えている範囲だけ描く
      if (isVisible) {
        if (token.kind !== 'whitespace') {
          ctx.fillStyle = state.palette[token.kind];
          this.fillTabbed(tokenText, x, textY, offsetInLine);
        }
        if (state.showWhitespace) this.drawWhitespace(state.palette, tokenText, x, lineTop, offsetInLine);
      }
      x += tokenWidth;
    }
    return x - originX;
  }

  /** IME で変換中の文字列の下線 */
  private drawCompositionUnderline(state: RenderState, composition: string, displayText: string, lineTop: number, originX: number) {
    const { ctx, metrics } = this;
    const compositionStart = state.cursor.column;
    const left = metrics.width(displayText.slice(0, compositionStart));
    const right = metrics.width(displayText.slice(0, compositionStart + composition.length));

    ctx.fillStyle = state.palette.plain;
    ctx.fillRect(originX + left, lineTop + LINE_HEIGHT - 4, right - left, 1.5);
  }

  // ----- カーソル・行番号 -----

  private drawCaret(state: RenderState, scrollTop: number, originX: number) {
    const textBeforeCaret = state.lines[state.cursor.line].slice(0, state.cursor.column) + state.composition;
    const x = this.metrics.width(textBeforeCaret);
    this.ctx.fillStyle = state.palette.caret;
    this.ctx.fillRect(originX + x, state.cursor.line * LINE_HEIGHT - scrollTop + 2, 1.5, LINE_HEIGHT - 4);
  }

  private drawGutter(state: RenderState, firstLine: number, lastLine: number, scrollTop: number) {
    const { ctx } = this;
    const { palette } = state;

    ctx.fillStyle = palette.gutter;
    ctx.fillRect(0, 0, GUTTER, state.height);

    ctx.textAlign = 'right';
    for (let lineIndex = firstLine; lineIndex <= lastLine; lineIndex++) {
      const isCursorLine = lineIndex === state.cursor.line;
      ctx.fillStyle = isCursorLine ? palette.plain : palette.gutterText;
      ctx.fillText(String(lineIndex + 1), GUTTER - 10, lineIndex * LINE_HEIGHT - scrollTop + LINE_HEIGHT / 2 + 1);
    }
  }

  // ----- 文字・空白 -----

  /** タブを含む文字列を、タブストップに合わせて描く。startX は x の行頭からの距離 */
  private fillTabbed(text: string, x: number, y: number, startX: number) {
    const { ctx, metrics } = this;
    if (!text.includes('\t')) {
      ctx.fillText(text, x, y);
      return;
    }

    let offsetX = startX;
    text.split('\t').forEach((part, index) => {
      if (index > 0) offsetX += metrics.tabAdvance(offsetX); // 区切りのタブ
      if (part) ctx.fillText(part, x + offsetX - startX, y);
      offsetX += ctx.measureText(part).width;
    });
  }

  /** 空白の可視化: 半角スペース=点、タブ=矢印、全角スペース=赤い枠(文字列・コメント内も対象) */
  private drawWhitespace(palette: Palette, text: string, x: number, lineTop: number, startX: number) {
    if (!/[ \t\u3000]/.test(text)) return;
    const metrics = this.metrics;
    const centerY = lineTop + LINE_HEIGHT / 2;

    const whitespaceRuns = /[ \t\u3000]+/g;
    let run: RegExpExecArray | null;
    while ((run = whitespaceRuns.exec(text))) {
      // 空白の連なりの開始位置(行頭からの距離)から、1文字ずつ進めながら描く
      let offsetX = startX + (run.index ? metrics.width(text.slice(0, run.index), startX) : 0);

      for (const char of run[0]) {
        const charX = x + (offsetX - startX);
        if (char === ' ') offsetX += this.drawSpaceDot(palette, charX, centerY);
        else if (char === '\t') offsetX += this.drawTabArrow(palette, charX, centerY, offsetX);
        else if (char === '\u3000') offsetX += this.drawFullWidthSpace(palette, char, charX, lineTop);
        // 空白の種類を足すときは、ここに分岐を足す(全角スペースへ誤って落ちないよう明示してある)
      }
    }
  }

  /** 半角スペース: 小さな点。進んだ幅を返す */
  private drawSpaceDot(palette: Palette, charX: number, centerY: number): number {
    const charWidth = this.metrics.charWidth;
    this.ctx.fillStyle = palette.whitespace;
    this.ctx.fillRect(charX + charWidth / 2 - 1, centerY, DOT_SIZE, DOT_SIZE);
    return charWidth;
  }

  /** タブ: 次のタブストップまでの矢印(→)。進んだ幅を返す */
  private drawTabArrow(palette: Palette, charX: number, centerY: number, offsetX: number): number {
    const ctx = this.ctx;
    const tabWidth = this.metrics.tabAdvance(offsetX);
    const arrowEnd = charX + tabWidth;
    const lineY = centerY + 1;

    ctx.strokeStyle = palette.whitespace;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(charX + ARROW_MARGIN, lineY); // 軸
    ctx.lineTo(arrowEnd - ARROW_MARGIN, lineY);
    ctx.moveTo(arrowEnd - ARROW_MARGIN - ARROW_HEAD, lineY - ARROW_HEAD); // 矢じり
    ctx.lineTo(arrowEnd - ARROW_MARGIN, lineY);
    ctx.lineTo(arrowEnd - ARROW_MARGIN - ARROW_HEAD, lineY + ARROW_HEAD);
    ctx.stroke();
    return tabWidth;
  }

  /** 全角スペース: 赤い枠と薄い塗り。進んだ幅を返す */
  private drawFullWidthSpace(palette: Palette, char: string, charX: number, lineTop: number): number {
    const ctx = this.ctx;
    const fullWidth = this.metrics.width(char);

    ctx.fillStyle = palette.fullWidthSpaceFill;
    ctx.fillRect(charX, lineTop + 2, fullWidth, LINE_HEIGHT - 4);
    ctx.strokeStyle = palette.fullWidthSpaceBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(charX + 0.5, lineTop + 2.5, fullWidth - 1, LINE_HEIGHT - 5);
    return fullWidth;
  }
}
