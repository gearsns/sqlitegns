/**
 * 【部品: controller / フィルターメニューの状態】
 * 列ヘッダの ▼ ボタン（または列ヘッダの右クリック）で開く、値の一覧メニューの開閉と位置。
 * メニューの中身（チェックボックスなど）は components/FilterMenu.tsx。条件の保持と適用は store（rowFilter.ts）が持つ。
 *
 * 位置は開いたときに決める（開いている間にスクロール・ウィンドウのサイズ変更をしたら閉じる）。列ヘッダの下に、列の左端をそろえて置く。
 * グリッドの外枠（overflow: hidden）で切れないよう、画面の座標（position: fixed）で置く。小さい表でもメニューが全部見える。
 */
import { createSignal } from "solid-js";
import type { GridContext } from "./context";
import type { Viewport } from "./viewport";

/** メニューの幅(px)。FilterMenu.tsx の見た目と合わせる */
export const FILTER_MENU_WIDTH = 260;

export interface FilterMenuState {
    /** 条件を付ける列 */
    col: number;
    /** メニューの左上（画面の左上からの px。position: fixed の座標） */
    x: number;
    y: number;
}

export function createFilterMenu(ctx: GridContext, viewport: Viewport) {
    const { store, els } = ctx;
    const [state, setState] = createSignal<FilterMenuState | null>(null);

    /** 列 col のメニューを開く。すでに開いていれば、その列のメニューに切り替える。フィルターが使えないときは何もしない */
    function open(col: number) {
        if (!store.filterEnabled || col < 0 || col >= store.cols) return;
        const rect = els.root.getBoundingClientRect();
        const left = rect.left + viewport.cellRect(0, col).x;
        // 画面の右にはみ出さないように寄せる
        const maxLeft = Math.max(0, window.innerWidth - FILTER_MENU_WIDTH - 8);
        setState({ col, x: Math.min(Math.max(0, left), maxLeft), y: rect.top + store.headerHeight });
    }

    /** 閉じる。フォーカスは、入力を受ける裏の input に戻す */
    function close() {
        if (state() === null) return;
        setState(null);
        els.input?.focus();
    }

    return { state, open, close, isOpen: () => state() !== null };
}

export type FilterMenuController = ReturnType<typeof createFilterMenu>;
