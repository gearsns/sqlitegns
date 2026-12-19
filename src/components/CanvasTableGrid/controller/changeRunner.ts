/**
 * 【部品: controller / onChange の実行とロック】
 * ユーザー操作で値が変わったとき props.onChange を呼び、完了（Promise の解決）まで
 * 編集系の操作をロックする。読み取り専用(readOnly)の判定もここ。
 *
 * 編集系の操作（入力・貼り付け・削除・Undo など）は、必ず locked() を見て始めること。
 */
import { createEffect, createSignal } from "solid-js";
import type { CellValue, SelectionRange } from "../types";
import type { EditToken } from "../store/createGridStore";
import type { GridContext } from "./context";

export function createChangeRunner(ctx: GridContext, requestRender: () => void) {
    const { props, store } = ctx;
    const [pendingCount, setPendingCount] = createSignal(0);
    /** true の間は onChange の処理待ち。編集系の操作をすべて禁止する。 */
    const busy = () => pendingCount() > 0;
    /** 編集系の操作を受け付けない状態（onChange 処理中 または 読み取り専用） */
    const locked = () => busy() || !!props.readOnly;

    /**
     * onChange を実行する（await して完了を待つ）。
     * 呼び出し元となる編集操作（beginEdit・handlePaste・handleCut・Undo/Redo等）は
     * すべて busy() を見て新しい編集の開始を止めているため、この関数の実行中に
     * 別の onChange が呼ばれることはない。キューで直列化しなくても、
     * 「busyの間は次の編集を始められない」というロックだけで結果的に直列になる。
     */
    async function runOnChange(row: number, col: number, value: CellValue, token: EditToken) {
        if (!props.onChange) return;
        setPendingCount((n) => n + 1);
        try {
            await props.onChange(row, col, value, {
                edits: token?.edits,
                mergeEdits: (changes) => store.mergeCellEdits(token, changes),
            });
        } catch (err) {
            console.error("[canvas-table-grid] onChange でエラーが発生しました:", err);
        } finally {
            setPendingCount((n) => Math.max(0, n - 1));
            requestRender();
        }
    }

    // busy の変化を親コンポーネントへ通知
    createEffect(() => {
        props.onBusyChange?.(busy());
    });

    // ---------- セル単位の編集ロック（props.isCellLocked） ----------

    /** 表示行 row・列 col のセルがロックされているか */
    const cellLocked = (row: number, col: number) => !!props.isCellLocked?.(store.dataRowOf(row), col);

    let lastNotifiedAt = 0;
    /** ロックされたセルへの編集を止めたことを知らせる。連続した操作（キーを押しっぱなし等）は 1 回にまとめる */
    function notifyLocked(row: number, col: number) {
        const now = Date.now();
        if (now - lastNotifiedAt < 800) return;
        lastNotifiedAt = now;
        props.onLockedCellEdit?.({ row: store.dataRowOf(row), col });
    }

    /** 範囲の中で最初にロックされているセル（なければ null） */
    function firstLockedIn(range: SelectionRange): { row: number; col: number } | null {
        if (!props.isCellLocked) return null;
        for (let r = range.r1; r <= range.r2; r++) {
            for (let c = range.c1; c <= range.c2; c++) {
                if (cellLocked(r, c)) return { row: r, col: c };
            }
        }
        return null;
    }

    /** 範囲を空にする。ロックされたセルは飛ばす（Delete・切り取り用）。戻り値は store.clearRange と同じ */
    function clearRange(range: SelectionRange): EditToken {
        if (!props.isCellLocked) return store.clearRange(range);
        const first = firstLockedIn(range);
        const token = store.setRangeValues(range, (r, c) => (cellLocked(r, c) ? store.getCell(r, c) : null));
        if (first) notifyLocked(first.row, first.col);
        return token;
    }

    return { busy, locked, runOnChange, cellLocked, notifyLocked, firstLockedIn, clearRange };
}

export type ChangeRunner = ReturnType<typeof createChangeRunner>;
