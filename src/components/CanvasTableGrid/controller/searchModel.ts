/**
 * 【部品: controller / 検索の状態】
 * 検索バーの状態（開閉・検索語・オプション・現在の一致）と、一致したセルの一覧を持つ。
 * セルの移動やスクロールはしない（それは search.ts）。描画（renderer）はここの `visual()` だけを読む。
 *
 * 検索の対象は「いま表示されている文字列」（書式適用後）と生の値のどちらか。
 * 大文字小文字を区別しないときは、全角/半角の違い（ＡＢＣ と ABC、ｱ と ア など）も同じとみなす。
 * 一致は表示行 × 列の順（左から右、上から下）に並ぶ。ツリーで折りたたまれて見えない行は対象外。
 */
import { createMemo, createSignal } from "solid-js";
import { formatCellValue } from "../format";
import { resolveCellFormat } from "../rendering/cellFormat";
import type { SearchVisual } from "../rendering/drawSearch";
import type { GridContext } from "./context";

export interface SearchMatch {
  row: number;
  col: number;
}

interface Matcher {
  test: (text: string) => boolean;
}

/** 検索語から、文字列が一致するかの判定関数を作る。検索語が空なら null、正規表現が不正なら "invalid" */
function buildMatcher(query: string, caseSensitive: boolean, useRegex: boolean): Matcher | "invalid" | null {
  if (query === "") return null;
  if (useRegex) {
    try {
      const re = new RegExp(query, caseSensitive ? "" : "i");
      return { test: (text) => re.test(text) };
    } catch {
      return "invalid";
    }
  }
  if (caseSensitive) return { test: (text) => text.includes(query) };
  const needle = query.normalize("NFKC").toLowerCase();
  return { test: (text) => text.normalize("NFKC").toLowerCase().includes(needle) };
}

export function createSearchModel(ctx: GridContext) {
  const { props, store } = ctx;

  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [caseSensitive, setCaseSensitive] = createSignal(false);
  const [useRegex, setUseRegex] = createSignal(false);
  /** 現在の一致の番号（matches() の添字。一致がなければ -1） */
  const [current, setCurrent] = createSignal(-1);
  /** 検索バーの入力欄へフォーカスを移す合図（Ctrl+F のたびに増やす） */
  const [focusTick, setFocusTick] = createSignal(0);

  const matcher = createMemo(() => buildMatcher(query(), caseSensitive(), useRegex()));
  const invalid = () => matcher() === "invalid";

  const matches = createMemo<SearchMatch[]>(() => {
    const m = matcher();
    // 閉じている間は、データが変わっても何も走査しない
    if (!open() || !m || m === "invalid") return [];

    const found: SearchMatch[] = [];
    const rows = store.rows;
    const cols = store.cols;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const value = store.getCell(r, c);
        if (value == null || value === "") continue;
        const format = resolveCellFormat(store, props.getCellFormat, r, c, value);
        const shown = formatCellValue(value, format);
        if (m.test(shown) || (typeof value === "number" && m.test(String(value)))) {
          found.push({ row: r, col: c });
        }
      }
    }
    return found;
  });

  const keys = createMemo(() => {
    const cols = store.cols;
    return new Set(matches().map((m) => m.row * cols + m.col));
  });

  /** 描画に渡す内容（閉じている・一致がないときは null） */
  const visual = createMemo<SearchVisual | null>(() => {
    if (!open() || keys().size === 0) return null;
    return { keys: keys(), current: matches()[current()] ?? null };
  });

  return {
    open,
    setOpen,
    query,
    setQuery,
    caseSensitive,
    setCaseSensitive,
    useRegex,
    setUseRegex,
    current,
    setCurrent,
    focusTick,
    requestFocus: () => setFocusTick((n) => n + 1),
    invalid,
    matches,
    visual,
  };
}

export type SearchModel = ReturnType<typeof createSearchModel>;
