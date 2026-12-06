/**
 * 【部品: controller / 検索の操作】
 * 検索バーの開閉と、一致セルへの移動（次へ・前へ）。状態は searchModel.ts にあり、ここは動かすだけ。
 *   - 検索語・オプションが変わったら、アクティブセル以降で最初の一致へ移る
 *   - 次へ・前へは、端で反対側へ回り込む
 *   - 移動はアクティブセルの選択とスクロールだけで、フォーカスは検索バーに残す
 */
import { createEffect, on, untrack } from "solid-js";
import type { GridContext } from "./context";
import type { Navigation } from "./navigation";
import type { SearchModel } from "./searchModel";

export function createSearch(
    ctx: GridContext,
    model: SearchModel,
    deps: { navigation: Navigation; requestRender: () => void }
) {
    const { store, els } = ctx;
    const { navigation, requestRender } = deps;

    /** 検索機能を使えるか（props.searchable。既定 true） */
    const enabled = () => ctx.props.searchable !== false;

    function jump(index: number) {
        const m = model.matches()[index];
        if (!m) return;
        model.setCurrent(index);
        navigation.moveActiveTo(m.row, m.col, false);
        requestRender();
    }

    /** 次(1)・前(-1)の一致へ。端では反対側へ回り込む */
    function step(direction: 1 | -1) {
        const list = model.matches();
        if (list.length === 0) return;
        const from = model.current();
        const next = from < 0 ? (direction === 1 ? 0 : list.length - 1) : (from + direction + list.length) % list.length;
        jump(next);
    }

    /** 検索バーを開いて入力欄にフォーカスする（すでに開いていれば、フォーカスだけ移す） */
    function openBar() {
        if (!enabled()) return;
        model.setOpen(true);
        model.requestFocus();
    }

    function close() {
        if (!model.open()) return;
        model.setOpen(false);
        model.setCurrent(-1);
        els.input.focus(); // キー操作をグリッドへ戻す
        requestRender();
    }

    // 検索語・オプション・開閉が変わったら、アクティブセル以降の最初の一致へ移る
    createEffect(
        on(
            [model.query, model.caseSensitive, model.useRegex, model.open],
            () => {
                if (!model.open()) return;
                const list = model.matches();
                if (list.length === 0) {
                    model.setCurrent(-1);
                    return;
                }
                const a = store.activeCell();
                let index = list.findIndex((m) => m.row > a.row || (m.row === a.row && m.col >= a.col));
                if (index < 0) index = 0;
                jump(index);
            },
            { defer: true }
        )
    );

    // データの編集などで一致が減ったとき、現在の番号が範囲外にならないようにする
    createEffect(() => {
        const n = model.matches().length;
        if (untrack(model.current) >= n) model.setCurrent(n - 1);
    });

    return { enabled, openBar, close, step, isOpen: model.open };
}

export type Search = ReturnType<typeof createSearch>;
