/**
 * 【部品: controller / セル移動】
 * アクティブセルの移動（相対・絶対・ジャンプ）。移動したら画面内に表示されるようスクロールする。
 */
import { clamp, findFirstVisible } from "../lib/geometry";
import type { GridContext } from "./context";
import type { Viewport } from "./viewport";

export function createNavigation(ctx: GridContext, viewport: Viewport, requestRender: () => void) {
    const { props, store, els } = ctx;

    /** アクティブセル（または拡張時は選択の可動端）を絶対位置(row,col)に移動する */
    function moveActiveTo(row: number, col: number, extend: boolean) {
        const r = clamp(row, 0, store.rows - 1);
        const c = clamp(col, 0, store.cols - 1);
        store.selectCell(r, c, extend);
        props.onActiveCellChange?.(store.activeCell().row, store.activeCell().col);
        viewport.ensureVisible(r, c);
    }

    function moveActive(dRow: number, dCol: number, extend: boolean) {
        // 拡張時は選択の可動端(focus)を動かし、通常時はアクティブセルを動かす
        const base = extend ? store.selection().focus : store.activeCell();
        moveActiveTo(base.row + dRow, base.col + dCol, extend);
    }

    /**
     * 1画面ぶん上下（dir = -1 / 1）へ移動する（PageUp / PageDown）。
     * Excel と同じく、スクロールも1画面ぶん動かして、アクティブセルの画面上の位置を保つ。
     * extend が true なら選択の可動端(focus)を動かして範囲を拡張する。
     */
    function movePage(dir: -1 | 1, extend: boolean) {
        const base = extend ? store.selection().focus : store.activeCell();
        const m = viewport.metrics();
        const v = viewport.paneViewport();
        const inTop = base.row < store.splitRows; // 固定・分割した上 pane の中にいる間は、その pane の高さを1画面とする
        const pageH = Math.max(1, inTop ? v.topH : v.bottomH);

        // 現在行の上端から1画面ぶんずれた位置にある行へ。行が1画面より高くても最低1行は動く
        const targetY = clamp(m.rowOffsets[base.row] + dir * pageH, 0, Math.max(0, m.rowOffsets[store.rows] - 1));
        let target = findFirstVisible(m.rowOffsets, targetY);
        if (target === base.row) target = base.row + dir;

        // スクロールを先に動かす（moveActiveTo 内の ensureVisible は、すでに見えていれば何もしない）
        if (!inTop) {
            const sc = store.scroll();
            store.setScroll(viewport.clampScroll({ ...sc, y: sc.y + dir * pageH }));
        }
        moveActiveTo(target, base.col, extend);
    }

    /** 1画面ぶん左右（dir = -1 / 1）へ移動する（Alt+PageUp / Alt+PageDown） */
    function movePageHorizontal(dir: -1 | 1, extend: boolean) {
        const base = extend ? store.selection().focus : store.activeCell();
        const m = viewport.metrics();
        const v = viewport.paneViewport();
        const inLeft = base.col < store.splitCols;
        const pageW = Math.max(1, inLeft ? v.leftW : v.rightW);

        const targetX = clamp(m.colOffsets[base.col] + dir * pageW, 0, Math.max(0, m.colOffsets[store.cols] - 1));
        let target = findFirstVisible(m.colOffsets, targetX);
        if (target === base.col) target = base.col + dir;

        if (!inLeft) {
            const sc = store.scroll();
            store.setScroll(viewport.clampScroll({ ...sc, x: sc.x + dir * pageW }));
        }
        moveActiveTo(base.row, target, extend);
    }

    const isEmptyCell = (row: number, col: number) => {
        const v = store.getCell(row, col);
        return v == null || v === "";
    };

    /**
     * データのかたまりの端へジャンプする（Ctrl+矢印）。Excel と同じ規則:
     *  - 今のセルと隣のセルがどちらも入力済み → 連続する入力済みセルの最後まで
     *  - それ以外 → 次に入力済みのセルまで（なければ表の端まで）
     * extend が true なら選択を拡張する（Ctrl+Shift+矢印）。
     */
    function jumpToEdge(dRow: number, dCol: number, extend: boolean) {
        const base = extend ? store.selection().focus : store.activeCell();
        const inBounds = (r: number, c: number) => r >= 0 && r < store.rows && c >= 0 && c < store.cols;
        let r = base.row;
        let c = base.col;

        const nr = r + dRow;
        const nc = c + dCol;
        if (!inBounds(nr, nc)) return moveActiveTo(r, c, extend);

        if (!isEmptyCell(r, c) && !isEmptyCell(nr, nc)) {
            // 連続する入力済みセルの最後まで進む
            r = nr;
            c = nc;
            while (inBounds(r + dRow, c + dCol) && !isEmptyCell(r + dRow, c + dCol)) {
                r += dRow;
                c += dCol;
            }
        } else {
            // 次の入力済みセルまで空白を飛ばす。見つからなければ表の端
            r = nr;
            c = nc;
            while (isEmptyCell(r, c) && inBounds(r + dRow, c + dCol)) {
                r += dRow;
                c += dCol;
            }
        }
        moveActiveTo(r, c, extend);
    }

    /** 外部（ref 経由）からの指定セルへのジャンプ。選択・スクロール・フォーカスをまとめて行う */
    function jumpToCell(row: number, col: number) {
        const r = clamp(row, 0, store.rows - 1);
        const c = clamp(col, 0, store.cols - 1);

        // セルを選択
        store.selectCell(r, c, false);
        props.onActiveCellChange?.(r, c);

        // 画面内に表示されるように、スクロールを調整
        viewport.ensureVisible(r, c);

        // 必要に応じて入力欄にフォーカスを戻し、再描画
        els.input.focus();
        requestRender();
    }

    return { moveActiveTo, moveActive, movePage, movePageHorizontal, jumpToEdge, jumpToCell };
}

export type Navigation = ReturnType<typeof createNavigation>;
