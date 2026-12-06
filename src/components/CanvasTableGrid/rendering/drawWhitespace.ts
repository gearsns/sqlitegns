/**
 * 【部品: rendering / 空白の可視化】
 * セルの文字列のタブと全角スペースを見えるようにする（半角スペースは印をつけない）。
 *   タブ = 次のタブストップまでの矢印(→) / 全角スペース = 文字の下端に出る、低い灰色の破線の四角い枠
 * canvas の fillText はタブを1文字ぶんの空白としてしか描かないので、
 * 対象を含む文字列だけ、1つずつ幅を測って自前で並べて描く（含まない文字列は従来どおり fillText 1回）。
 */
import type { GridTheme } from "../types";

/** 可視化の対象（タブ・全角スペース） */
const WHITESPACE = /[\t\u3000]/;
/** タブ幅（半角の桁数）。SQL エディタの既定と同じ 4 */
const TAB_COLUMNS = 4;
/** 全角スペースの枠: 破線の長さ・すき間(px)、枠の高さ(フォントサイズに対する比、最低 MIN_BOX_HEIGHT px)、文字の中心から枠の下端までの距離(同比) */
const DASH = [1, 1];
const BOX_HEIGHT_RATIO = 0.3;
const MIN_BOX_HEIGHT = 4;
const BOX_BOTTOM_OFFSET = 0.5;
const ARROW_MARGIN = 2;
const ARROW_HEAD = 3;

export function hasVisibleWhitespace(text: string): boolean {
  return WHITESPACE.test(text);
}

type Piece =
  | { kind: "text"; text: string; x: number; w: number }
  | { kind: "tab" | "full"; x: number; w: number };

/** 文字列を「文字の連なり」と「空白1つ」に分け、左端を 0 とした位置と幅を求める */
function layout(ctx: CanvasRenderingContext2D, text: string, fontSize: number): { pieces: Piece[]; width: number } {
  const tabStop = ctx.measureText("0").width * TAB_COLUMNS || ctx.measureText(" ").width * TAB_COLUMNS;
  const fullW = ctx.measureText("\u3000").width || fontSize;

  const pieces: Piece[] = [];
  let x = 0;
  let run = "";
  const flush = () => {
    if (!run) return;
    const w = ctx.measureText(run).width;
    pieces.push({ kind: "text", text: run, x, w });
    x += w;
    run = "";
  };
  for (const ch of text) {
    if (ch === "\t") { flush(); const w = tabStop - (x % tabStop); pieces.push({ kind: "tab", x, w }); x += w; }
    else if (ch === "\u3000") { flush(); pieces.push({ kind: "full", x, w: fullW }); x += fullW; }
    else run += ch;
  }
  flush();
  return { pieces, width: x };
}

/**
 * 空白を可視化しながらテキストを描く。呼び出し側がクリップ・色・フォントを設定済みであること。
 * @param anchorX  align に応じた基準の x（left = 左端 / right = 右端 / center = 中央）
 * @param centerY  テキストの縦の中心（textBaseline = "middle" の y）
 */
export function drawTextWithWhitespace(
  ctx: CanvasRenderingContext2D,
  theme: GridTheme,
  text: string,
  anchorX: number,
  centerY: number,
  align: "left" | "center" | "right"
): void {
  const { pieces, width } = layout(ctx, text, theme.fontSize);
  const left = align === "left" ? anchorX : align === "right" ? anchorX - width : anchorX - width / 2;

  const textFill = ctx.fillStyle;
  const markColor = theme.whitespaceColor ?? "#aab1b9";
  const markY = Math.round(centerY + 1);

  ctx.textAlign = "left";
  for (const p of pieces) {
    const x = left + p.x;
    switch (p.kind) {
      case "text":
        ctx.fillStyle = textFill;
        ctx.fillText(p.text, Math.round(x), Math.round(centerY));
        break;
      case "tab": {
        const end = x + p.w - ARROW_MARGIN;
        ctx.strokeStyle = markColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + ARROW_MARGIN, markY + 0.5);
        ctx.lineTo(end, markY + 0.5);
        ctx.moveTo(end - ARROW_HEAD, markY + 0.5 - ARROW_HEAD);
        ctx.lineTo(end, markY + 0.5);
        ctx.lineTo(end - ARROW_HEAD, markY + 0.5 + ARROW_HEAD);
        ctx.stroke();
        break;
      }
      case "full": {
        // 文字の下端に、高さが文字の約1/4の灰色の破線の枠（左右を1pxずつ空けるので、連続しても1つずつ区切れて見える）
        const h = Math.max(MIN_BOX_HEIGHT, Math.round(theme.fontSize * BOX_HEIGHT_RATIO));
        const bottom = Math.round(centerY + theme.fontSize * BOX_BOTTOM_OFFSET);
        const left = Math.round(x) + 1;
        const w = Math.max(0, Math.round(x + p.w) - 1 - left);
        ctx.strokeStyle = markColor;
        ctx.lineWidth = 1;
        ctx.setLineDash(DASH);
        ctx.strokeRect(left + 0.5, bottom - h + 0.5, Math.max(0, w - 1), h - 1);
        ctx.setLineDash([]);
        break;
      }
    }
  }
  ctx.fillStyle = textFill;
}
