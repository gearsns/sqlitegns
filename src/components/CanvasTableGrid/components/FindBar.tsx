/**
 * 【部品: components / 検索バー】
 * グリッドの右上に重ねる検索バー。入力欄とボタンだけで、検索そのものは controller/search*.ts が持つ。
 *   Enter / F3 … 次の一致   Shift+Enter / Shift+F3 … 前の一致   Esc … 閉じる   Ctrl+F … 検索語を全選択
 * ボタンは mousedown でフォーカスを奪わせない（クリックしても入力欄のまま、Enter / Esc が効く）。
 *
 * IME 対応: 変換中（未確定）の文字では検索しない。確定したときに検索する。
 * 通常の入力はデバウンスして、打鍵のたびに走査・ジャンプ・再描画が起きないようにする。
 * 入力欄は value を書き戻さない（変換中に value を書き換えると IME が乱れるため）。
 */
const SEARCH_DEBOUNCE_MS = 150;

import { createEffect, on, onCleanup, onMount, Show, type Component } from "solid-js";
import type { GridController } from "../controller/createGridController";
import { findBarStyle, findButtonStyle, findCountStyle, findInputStyle } from "../styles";

/** 開いている間だけ作られる本体。作られた時点で入力欄が存在するので、onMount でフォーカスできる */
const FindBarContent: Component<{ ctrl: GridController }> = (props) => {
    const { search, theme } = props.ctrl;
    const model = search.model;
    let inputEl!: HTMLInputElement;

    let composing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** 待っている検索があれば、いますぐ実行する。実行したら true */
    function flushQuery(): boolean {
        if (timer === undefined) return false;
        clearTimeout(timer);
        timer = undefined;
        model.setQuery(inputEl.value);
        return true;
    }
    function scheduleQuery() {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = undefined;
            model.setQuery(inputEl.value);
        }, SEARCH_DEBOUNCE_MS);
    }
    onCleanup(() => timer !== undefined && clearTimeout(timer));

    const focusInput = () => {
        inputEl.focus();
        inputEl.select();
    };
    onMount(() => {
        inputEl.value = model.query(); // 前回の検索語を復元する（以降は入力欄を書き換えない）
        focusInput();
    });
    // すでに開いている状態で Ctrl+F が押されたとき
    createEffect(on(model.focusTick, focusInput, { defer: true }));

    const countText = () => {
        if (model.query() === "") return "";
        if (model.invalid()) return "式が不正";
        const n = model.matches().length;
        if (n === 0) return "一致なし";
        return `${model.current() + 1} / ${n}`;
    };

    function onKeyDown(e: KeyboardEvent) {
        if (e.isComposing || composing) return; // IME の変換確定の Enter では移動しない
        if (e.key === "Enter") {
            e.preventDefault();
            // 入力直後の Enter は、デバウンス待ちの検索を先に実行する（その最初の一致へ移るだけで、さらに次へは進まない）
            if (!flushQuery()) search.step(e.shiftKey ? -1 : 1);
        } else if (e.key === "F3") {
            e.preventDefault();
            search.step(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
            e.preventDefault();
            search.close();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
            e.preventDefault();
            inputEl.select();
        }
    }

    const keepFocus = (e: MouseEvent) => e.preventDefault();

    return (
        <div style={findBarStyle(theme)} onKeyDown={onKeyDown}>
                <input
                    ref={inputEl}
                    style={findInputStyle(theme, model.invalid())}
                    placeholder="検索"
                    autocomplete="off"
                    spellcheck={false}
                    onInput={(e) => {
                        if (composing || e.isComposing) return; // 変換中は検索しない
                        scheduleQuery();
                    }}
                    onCompositionStart={() => {
                        composing = true;
                        if (timer !== undefined) clearTimeout(timer);
                        timer = undefined;
                    }}
                    onCompositionEnd={() => {
                        composing = false;
                        model.setQuery(inputEl.value); // 確定したらすぐ検索する
                    }}
                />
                <button
                    type="button"
                    tabindex={-1}
                    title="大文字と小文字を区別"
                    style={findButtonStyle(theme, model.caseSensitive())}
                    onMouseDown={keepFocus}
                    onClick={() => model.setCaseSensitive((v) => !v)}
                >
                    Aa
                </button>
                <button
                    type="button"
                    tabindex={-1}
                    title="正規表現"
                    style={findButtonStyle(theme, model.useRegex())}
                    onMouseDown={keepFocus}
                    onClick={() => model.setUseRegex((v) => !v)}
                >
                    .*
                </button>
                <span style={findCountStyle}>{countText()}</span>
                <button
                    type="button"
                    tabindex={-1}
                    title="前へ (Shift+Enter / Shift+F3)"
                    style={findButtonStyle(theme)}
                    onMouseDown={keepFocus}
                    onClick={() => search.step(-1)}
                >
                    ↑
                </button>
                <button
                    type="button"
                    tabindex={-1}
                    title="次へ (Enter / F3)"
                    style={findButtonStyle(theme)}
                    onMouseDown={keepFocus}
                    onClick={() => search.step(1)}
                >
                    ↓
                </button>
                <button
                    type="button"
                    tabindex={-1}
                    title="閉じる (Esc)"
                    style={findButtonStyle(theme)}
                    onMouseDown={keepFocus}
                    onClick={() => search.close()}
                >
                    ×
                </button>
        </div>
    );
};

export const FindBar: Component<{ ctrl: GridController }> = (props) => (
    <Show when={props.ctrl.search.model.open()}>
        <FindBarContent ctrl={props.ctrl} />
    </Show>
);
