import type { GridTheme } from '../components/CanvasTableGrid'

/** グリッドの行の高さ(px)。Handsontable 版の行の高さ(24px)に合わせる */
export const GRID_ROW_HEIGHT = 24
/** グリッドのスクロールバーの太さ(px)（CanvasTableGrid の SCROLLBAR_SIZE） */
export const GRID_SCROLLBAR = 12

export const GRID_THEME: Partial<GridTheme> = {
  fontFamily: "Menlo, Monaco, Consolas, 'Courier New', monospace",
  fontSize: 12,
}

/** 行番号の桁数に合わせた行ヘッダの幅(px) */
export const rowHeaderWidth = (rows: number, extra = 0) => Math.max(44, String(rows).length * 8 + 28 + extra)
