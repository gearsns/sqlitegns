/**
 * 【部品: lib / フィルターボタン（列ヘッダの ▼）】
 * 列ヘッダの右端に置く ▼ ボタンの位置。描画（drawHeaders）とクリック判定（pointer）で同じ計算を使う。
 * Solid・DOM に依存しない純粋関数。
 */

/** ボタンの幅(px) */
export const FILTER_BUTTON_W = 16;
/** ボタンの右端と列の右端のすきま(px)。列幅を変える掴み代（境界線の左右 5px）にかからないようにする */
export const FILTER_BUTTON_RIGHT_GAP = 5;
/** 列がこの幅より狭いときは、ボタンを出さない（ラベルが隠れてしまうため。列ヘッダの右クリックでは開ける） */
export const FILTER_BUTTON_MIN_COL_W = 36;

export interface FilterButtonRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/**
 * 列ヘッダ（左端 x・幅 colWidth・高さ headerHeight）の中の ▼ ボタンの矩形。列が狭すぎれば null。
 * 列の境界線（列幅変更の掴み代）にかからないよう、右に FILTER_BUTTON_RIGHT_GAP あける。
 */
export function filterButtonRect(x: number, colWidth: number, headerHeight: number): FilterButtonRect | null {
    if (colWidth < FILTER_BUTTON_MIN_COL_W) return null;
    return { x: x + colWidth - FILTER_BUTTON_W - FILTER_BUTTON_RIGHT_GAP, y: 2, w: FILTER_BUTTON_W, h: Math.max(0, headerHeight - 4) };
}

/** 座標 (px, py) がボタンの上か */
export function hitFilterButton(rect: FilterButtonRect | null, px: number, py: number): boolean {
    return !!rect && px >= rect.x && px < rect.x + rect.w && py >= rect.y && py < rect.y + rect.h;
}
