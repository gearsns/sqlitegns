/**
 * 【部品: components / フィルターメニュー】
 * 列ヘッダの ▼（または列ヘッダの右クリック）で開く、Excel のオートフィルター風の値の一覧。
 * 条件の保持・適用は store（rowFilter.ts）が持ち、ここはチェックボックスと OK / キャンセルだけ。
 *
 *   - 上の入力欄で値を探せる。入力すると、一致した値だけにチェックが入る（OK でその値の行だけを表示）。消すと元のチェックに戻る
 *   - 「(すべて選択)」は、いま一覧に出ている値をまとめて切り替える
 *   - OK … 適用して閉じる。Enter でも適用できる。Esc・メニューの外のクリックで、何もせず閉じる
 *   - 一覧は、メニューを開いた時点の値（ほかの列の条件を満たす行が対象）。開いている間にデータが変わっても作り直さない
 *   - 見える行が 0 行になる条件は適用できない（OK が押せない）
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from "solid-js";
import type { GridController } from "../controller/createGridController";
import { FILTER_MENU_WIDTH } from "../controller/filterMenu";
import { filterItemStyle, filterListStyle, filterMenuStyle, findButtonStyle, findInputStyle } from "../styles";

/** 一覧に出す値の最大数（多すぎると描画が重いので、検索で絞り込んでもらう） */
const LIST_LIMIT = 500;

/** 検索の比較用: 全角/半角・大文字小文字の違いを無視する */
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();

const FilterMenuContent: Component<{ ctrl: GridController; col: number; x: number; y: number }> = (props) => {
    const { store, theme, filterMenu } = props.ctrl;
    const col = props.col;

    // 値の一覧は開いた時点のものを使う（チェックのたびに作り直さない）
    const values = store.columnFilterValues(col);
    const allKeys = values.map((v) => v.key);
    const initial = store.columnFilterAllowed(col);

    const [checked, setChecked] = createSignal<ReadonlySet<string>>(new Set(initial ?? allKeys));
    const [query, setQuery] = createSignal("");
    /** 検索を始める前のチェック（検索語を消したら戻す） */
    let beforeSearch: ReadonlySet<string> | null = null;

    let rootEl!: HTMLDivElement;
    let inputEl!: HTMLInputElement;
    let allBoxEl: HTMLInputElement | undefined;

    const matchesFor = (q: string) => {
        const n = normalize(q);
        return n === "" ? values : values.filter((v) => normalize(v.label).includes(n));
    };
    /** 一覧に出ている値（検索で絞り込んだもの） */
    const matches = createMemo(() => matchesFor(query()));
    const shown = createMemo(() => matches().slice(0, LIST_LIMIT));

    const allVisibleChecked = () => matches().length > 0 && matches().every((v) => checked().has(v.key));
    const someVisibleChecked = () => matches().some((v) => checked().has(v.key));

    // 「(すべて選択)」の中間状態（一部だけチェック）
    createEffect(() => {
        if (allBoxEl) allBoxEl.indeterminate = !allVisibleChecked() && someVisibleChecked();
    });

    /** 適用する条件。全部の値にチェックが入っていれば、その列の条件は付けない（null） */
    const allowed = createMemo<ReadonlySet<string> | null>(() => {
        const c = checked();
        return allKeys.every((k) => c.has(k)) ? null : new Set(c);
    });
    /** 適用できるか: 1 つ以上の値にチェックがあり、見える行が 0 行にならない */
    const canApply = createMemo(() => {
        if (checked().size === 0) return false;
        return store.previewFilterCount(col, allowed()) > 0;
    });

    function onSearchInput(q: string) {
        if (q !== "" && beforeSearch === null) beforeSearch = checked();
        if (q === "") {
            if (beforeSearch) setChecked(beforeSearch);
            beforeSearch = null;
        } else {
            // 検索結果（一覧に出ていない分も含めて、一致した値すべて）にチェックを入れる
            setChecked(new Set(matchesFor(q).map((v) => v.key)));
        }
        setQuery(q);
    }

    function toggle(key: string) {
        const next = new Set(checked());
        if (next.has(key)) next.delete(key);
        else next.add(key);
        setChecked(next);
        beforeSearch = null; // 自分でチェックを変えたら、検索語を消しても元には戻さない
    }

    function toggleAllVisible() {
        const next = new Set(checked());
        if (allVisibleChecked()) matches().forEach((v) => next.delete(v.key));
        else matches().forEach((v) => next.add(v.key));
        setChecked(next);
        beforeSearch = null;
    }

    function apply() {
        if (!canApply()) return;
        if (store.setColumnFilter(col, allowed())) filterMenu.close();
    }

    function clearThisColumn() {
        if (store.setColumnFilter(col, null)) filterMenu.close();
    }

    function clearAll() {
        store.clearFilters();
        filterMenu.close();
    }

    function reapply() {
        // 0 行になる条件では何もしない（そのまま開いておく）
        if (store.reapplyFilter()) filterMenu.close();
    }

    function onKeyDown(e: KeyboardEvent) {
        if (e.isComposing) return; // IME の変換確定の Enter では適用しない
        if (e.key === "Escape") {
            e.preventDefault();
            filterMenu.close();
        } else if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") {
            e.preventDefault();
            apply();
        }
    }

    onMount(() => {
        // メニューの外を押したら閉じる（canvas は pointerdown を preventDefault するので、capture で先に受ける）
        const onDown = (e: PointerEvent) => {
            if (!rootEl.contains(e.target as Node)) filterMenu.close();
        };
        // 位置は開いたときに決めているので、ウィンドウのサイズが変わったら閉じる
        const onResize = () => filterMenu.close();
        document.addEventListener("pointerdown", onDown, true);
        window.addEventListener("resize", onResize);
        onCleanup(() => {
            document.removeEventListener("pointerdown", onDown, true);
            window.removeEventListener("resize", onResize);
        });
        inputEl.focus();
    });

    // 一覧の高さ: 画面の下にはみ出さないように狭める（検索欄・ボタン・余白の分を引く）
    const listMaxHeight = Math.max(80, Math.min(220, window.innerHeight - props.y - 170));

    const linkButton = (on: boolean) => ({
        ...findButtonStyle(theme),
        opacity: on ? "1" : "0.45",
        cursor: on ? "pointer" : "default",
    });

    return (
        <div
            ref={rootEl}
            style={filterMenuStyle(theme, props.x, props.y, FILTER_MENU_WIDTH)}
            onKeyDown={onKeyDown}
            onContextMenu={(e) => e.stopPropagation()}
        >
            <input
                ref={inputEl}
                style={{ ...findInputStyle(theme, false), width: "100%", "box-sizing": "border-box" }}
                placeholder="値を検索"
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => onSearchInput(e.currentTarget.value)}
            />
            <div style={filterListStyle(theme, listMaxHeight)}>
                <Show
                    when={matches().length > 0}
                    fallback={<div style={{ padding: "6px 10px", color: "#888888" }}>該当する値がありません</div>}
                >
                    <label style={{ ...filterItemStyle(theme), "border-bottom": `1px solid ${theme.gridLineColor}` }}>
                        <input
                            ref={allBoxEl}
                            type="checkbox"
                            checked={allVisibleChecked()}
                            onChange={toggleAllVisible}
                        />
                        <span>(すべて選択)</span>
                    </label>
                    <For each={shown()}>
                        {(v) => (
                            <label style={filterItemStyle(theme)} title={v.label}>
                                <input type="checkbox" checked={checked().has(v.key)} onChange={() => toggle(v.key)} />
                                <span
                                    style={{
                                        "min-width": "0",
                                        overflow: "hidden",
                                        "text-overflow": "ellipsis",
                                        "font-style": v.key === "" || v.label.startsWith("(") ? "italic" : "normal",
                                    }}
                                >
                                    {v.label}
                                </span>
                                <span style={{ "margin-left": "auto", color: "#8c8c8c", "padding-left": "8px" }}>{v.count}</span>
                            </label>
                        )}
                    </For>
                    <Show when={matches().length > LIST_LIMIT}>
                        <div style={{ padding: "4px 10px", color: "#888888" }}>
                            先頭 {LIST_LIMIT} 件のみ表示（全 {matches().length} 件）。検索で絞り込めます
                        </div>
                    </Show>
                </Show>
            </div>
            <div style={{ display: "flex", "justify-content": "flex-end", gap: "6px" }}>
                <button type="button" style={linkButton(canApply())} disabled={!canApply()} onClick={apply}>
                    OK
                </button>
                <button type="button" style={findButtonStyle(theme)} onClick={() => filterMenu.close()}>
                    キャンセル
                </button>
            </div>
            <Show when={store.filterActive()}>
                <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", "border-top": `1px solid ${theme.gridLineColor}`, "padding-top": "6px" }}>
                    <Show when={store.isColumnFiltered(col)}>
                        <button type="button" style={findButtonStyle(theme)} onClick={clearThisColumn}>
                            この列の条件を解除
                        </button>
                    </Show>
                    <button
                        type="button"
                        style={findButtonStyle(theme)}
                        title="フィルター中に編集して条件から外れた行を、いまの条件で隠し直します"
                        onClick={reapply}
                    >
                        再適用
                    </button>
                    <button type="button" style={findButtonStyle(theme)} onClick={clearAll}>
                        すべて解除
                    </button>
                </div>
            </Show>
        </div>
    );
};

export const FilterMenu: Component<{ ctrl: GridController }> = (props) => (
    // keyed: 開くたびに（別の列に切り替えたときも）作り直す
    <Show when={props.ctrl.filterMenu.state()} keyed>
        {(s) => <FilterMenuContent ctrl={props.ctrl} col={s.col} x={s.x} y={s.y} />}
    </Show>
);
