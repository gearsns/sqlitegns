/**
 * 【部品: rendering / 検索結果のハイライト】
 * 検索で一致したセルを、セルの上に半透明の色で重ねる（文字は消えない）。
 * 現在の一致（「次へ」で移動する対象）だけ、色を変えて枠を付ける。
 * 領域（ペイン）ごとに呼ばれ、見えている範囲のセルだけを走査する。
 */
import { cellRect } from "../lib/geometry";
import type { Pane } from "../lib/geometry";
import type { DrawFrame } from "./types";

/** 描画側が受け取る、検索結果の表示内容 */
export interface SearchVisual {
  /** 一致したセルの集合。キーは row * cols + col（表示行） */
  keys: ReadonlySet<number>;
  /** 現在の一致（なければ null） */
  current: { row: number; col: number } | null;
}

const DEFAULT_MATCH_FILL = "rgba(255, 213, 0, 0.38)";
const DEFAULT_CURRENT_FILL = "rgba(255, 140, 0, 0.45)";
const DEFAULT_CURRENT_BORDER = "#e8590c";

export function drawSearch(f: DrawFrame, pane: Pane, search: SearchVisual | null | undefined): void {
  if (!search || search.keys.size === 0) return;
  const { ctx, source, metrics, theme, scroll } = f;
  const { rows, cols } = pane;
  const colCount = source.cols;
  const cur = search.current;

  ctx.save();
  for (let r = rows.first; r < rows.end && metrics.rowOffsets[r] < rows.lastOffset; r++) {
    for (let c = cols.first; c < cols.end && metrics.colOffsets[c] < cols.lastOffset; c++) {
      if (!search.keys.has(r * colCount + c)) continue;
      const rect = cellRect(source, metrics, scroll, r, c);
      const isCurrent = !!cur && cur.row === r && cur.col === c;
      ctx.fillStyle = isCurrent
        ? theme.searchCurrentFill ?? DEFAULT_CURRENT_FILL
        : theme.searchMatchFill ?? DEFAULT_MATCH_FILL;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      if (isCurrent) {
        ctx.strokeStyle = theme.searchCurrentBorderColor ?? DEFAULT_CURRENT_BORDER;
        ctx.lineWidth = 2;
        ctx.strokeRect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
      }
    }
  }
  ctx.restore();
}
