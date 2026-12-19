/**
 * 【部品: store / 行フィルター】
 * 列ごとの「表示する値」の集合（Excel のオートフィルター相当）と、その結果として見える行の一覧。
 *
 * 見える行は「適用した時点の結果」を保持する（スナップショット）。セルの値が変わっても自動では作り直さない。
 * そのため、フィルター中に編集した行は、条件から外れても消えない（Excel と同じ）。
 * 作り直す（再適用する）のは、条件を変えたとき・reapply() を呼んだときだけ。
 *   - 行が末尾に追加されたとき（入力用の空行・INSERT）は、その行を見える行に足す（append）
 *   - 末尾の行が取り除かれたとき（Undo）は、一覧から外す（truncate）
 *
 * 隠れた行のデータは gridData にそのまま残る（表示から外すだけ）。履歴(Undo)・onChange・保存はデータ行の座標で動くので影響しない。
 * 条件に関係なく常に見せたい行（入力用の空行・新規追加行など）は、keepRow で指定する。
 *
 * ツリーとは併用できない（ツリーのときは enabled が false で、すべての操作が何もしない）。
 * 座標は「データ行」。表示行との変換は rowModel.ts が行う。
 */
import { createSignal } from "solid-js";
import type { CellValue } from "../types";
import type { GridData } from "./gridData";

/** NULL の値を表すキー（文字列の値とは決して重ならない） */
export const NULL_KEY = "\u0000NULL";

/** セルの値 → フィルターで比べるキー。数値 1 と文字列 "1" は同じ値として扱う */
export function filterKey(value: CellValue): string {
    return value == null ? NULL_KEY : String(value);
}

/** 値の一覧（フィルターのメニューに出す1項目） */
export interface FilterValue {
    key: string;
    /** 表示用。NULL は "(NULL)"、空文字は "(空白)" */
    label: string;
    /** その値を持つ行の数 */
    count: number;
}

export type FilterConditions = ReadonlyMap<number, ReadonlySet<string>>;

function labelOf(key: string): string {
    if (key === NULL_KEY) return "(NULL)";
    if (key === "") return "(空白)";
    return key;
}

/** 値の並び順: 数値は数値順、それ以外は自然順の文字列比較。NULL・空白は末尾 */
function compareValues(a: { key: string; sample: CellValue }, b: { key: string; sample: CellValue }): number {
    const rank = (k: string) => (k === NULL_KEY ? 2 : k === "" ? 1 : 0);
    const ra = rank(a.key);
    const rb = rank(b.key);
    if (ra !== rb) return ra - rb;
    if (typeof a.sample === "number" && typeof b.sample === "number") return a.sample - b.sample;
    return a.key.localeCompare(b.key, "ja", { numeric: true });
}

export function createRowFilter(grid: GridData, opts: { enabled: boolean; keepRow?: (dataRow: number) => boolean }) {
    const enabled = opts.enabled;
    const keepRow = opts.keepRow;

    const [conditions, setConditions] = createSignal<FilterConditions>(new Map());
    /** 見えているデータ行（昇順）。null = フィルターなし（全行） */
    const [rows, setRows] = createSignal<number[] | null>(null);
    /** 条件を適用し直すたびに増える（行の位置を指している表示（コピー枠など）を消すのに使う） */
    const [version, setVersion] = createSignal(0);

    /** 行 d が、exceptCol 以外のすべての条件を満たすか */
    function passes(d: number, conds: FilterConditions, exceptCol = -1): boolean {
        for (const [col, allowed] of conds) {
            if (col === exceptCol) continue;
            if (!allowed.has(filterKey(grid.getCell(d, col)))) return false;
        }
        return true;
    }

    /** 条件を満たす（または常に見せる）データ行の一覧を求める */
    function compute(conds: FilterConditions): number[] {
        const out: number[] = [];
        for (let d = 0, n = grid.rowCount(); d < n; d++) {
            if (keepRow?.(d) || passes(d, conds)) out.push(d);
        }
        return out;
    }

    /**
     * 条件を差し替えて適用する。見える行が 0 行になる条件は適用せず false を返す
     * （グリッドは 1 行以上を前提にしているため。メニュー側でも事前に previewCount で防ぐ）。
     */
    function commit(next: Map<number, ReadonlySet<string>>): boolean {
        if (!enabled) return false;
        if (next.size === 0) {
            setConditions(next);
            setRows(null);
            setVersion((v) => v + 1);
            return true;
        }
        const list = compute(next);
        if (list.length === 0) return false;
        setConditions(next);
        setRows(list);
        setVersion((v) => v + 1);
        return true;
    }

    /** 列 col の条件を設定する（allowed = 表示する値のキー。null でその列の条件を外す） */
    function setColumnFilter(col: number, allowed: ReadonlySet<string> | null): boolean {
        const next = new Map(conditions());
        if (allowed === null) next.delete(col);
        else next.set(col, new Set(allowed));
        return commit(next);
    }

    /** すべての条件を外す */
    function clear() {
        if (conditions().size === 0) return;
        commit(new Map());
    }

    /** いまの条件で、見える行を作り直す（フィルター中に編集して条件から外れた行を消す）。0 行になるなら何もしない */
    function reapply(): boolean {
        const conds = conditions();
        if (conds.size === 0) return true;
        return commit(new Map(conds));
    }

    /** 列 col に条件が付いているか */
    const isFiltered = (col: number) => conditions().has(col);
    /** 列 col の、いま表示する値のキー（条件がなければ null） */
    const allowedOf = (col: number): ReadonlySet<string> | null => conditions().get(col) ?? null;
    /** どこかの列に条件が付いているか */
    const active = () => rows() !== null;

    /**
     * 列 col の値の一覧。ほかの列の条件を満たす行だけを対象にする（Excel と同じ絞り込みの連動）。
     * 常に見せる行（keepRow）は対象にしない（入力用の空行の NULL が候補に混ざらないように）。
     */
    function values(col: number): FilterValue[] {
        const conds = conditions();
        const map = new Map<string, { key: string; sample: CellValue; count: number }>();
        for (let d = 0, n = grid.rowCount(); d < n; d++) {
            if (keepRow?.(d)) continue;
            if (!passes(d, conds, col)) continue;
            const v = grid.getCell(d, col);
            const key = filterKey(v);
            const hit = map.get(key);
            if (hit) hit.count++;
            else map.set(key, { key, sample: v, count: 1 });
        }
        return [...map.values()]
            .sort(compareValues)
            .map((e) => ({ key: e.key, label: labelOf(e.key), count: e.count }));
    }

    /**
     * 列 col の条件を allowed にしたとき、見える行が何行になるか（メニューのプレビュー用。適用はしない）。
     * 常に見せる行も数える。
     */
    function previewCount(col: number, allowed: ReadonlySet<string> | null): number {
        const next = new Map(conditions());
        if (allowed === null) next.delete(col);
        else next.set(col, allowed);
        if (next.size === 0) return grid.rowCount();
        let n = 0;
        for (let d = 0, total = grid.rowCount(); d < total; d++) {
            if (keepRow?.(d) || passes(d, next)) n++;
        }
        return n;
    }

    // ---- 行の増減（gridData のフックから呼ばれる） ----

    /** 末尾に n 行追加された。追加された行はそのまま見える */
    function append(n: number) {
        const cur = rows();
        if (cur === null || n <= 0) return;
        const start = grid.rowCount() - n;
        const added = Array.from({ length: n }, (_, i) => start + i);
        setRows([...cur, ...added]);
    }

    /** 行数が count に減った。一覧から取り除かれた行を外す。見える行がなくなる場合はフィルターを外す */
    function truncate(count: number) {
        const cur = rows();
        if (cur === null) return;
        const next = cur.filter((d) => d < count);
        if (next.length === 0) {
            setConditions(new Map());
            setRows(null);
            setVersion((v) => v + 1);
        } else {
            setRows(next);
        }
    }

    /** データ全体が差し替えられた。条件は新しいデータと合わないので外す */
    function reset() {
        setConditions(new Map());
        setRows(null);
        setVersion((v) => v + 1);
    }

    return {
        enabled,
        rows,
        version,
        active,
        isFiltered,
        allowedOf,
        values,
        previewCount,
        setColumnFilter,
        clear,
        reapply,
        append,
        truncate,
        reset,
    };
}

export type RowFilter = ReturnType<typeof createRowFilter>;
