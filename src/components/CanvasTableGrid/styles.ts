import type { JSX } from "solid-js";
import type { GridTheme } from "./types";

/**
 * CanvasTableGrid の見た目（インラインスタイル）を1箇所に集約したファイル。
 * - `xxxStyle` という名前の関数/定数は JSX の `style` 属性にそのまま渡せる
 *   `JSX.CSSProperties`（プロパティ名はケバブケース文字列）を返す。
 * - `editableInputStyle` だけは例外で、`Object.assign(el.style, ...)` で使う
 *   `CSSStyleDeclaration` 用（プロパティ名はキャメルケース）のオブジェクトを返す。
 * 色・フォントなどの値は極力 `GridTheme` から取るようにし、テーマを差し替えれば
 * 見た目全体に反映されるようにしている。
 */

/** ルート要素（外枠）のスタイル。`overrideStyle` には利用者が渡した `style` プロパティをそのまま重ねる。 */
export function rootStyle(theme: GridTheme, overrideStyle?: JSX.CSSProperties): JSX.CSSProperties {
  return {
    position: "relative",
    width: "100%",
    height: "100%",
    "min-height": "200px",
    overflow: "hidden",
    "font-family": theme.fontFamily,
    outline: "none",
    ...(overrideStyle ?? {}),
  };
}

/** canvas 要素のスタイル（テーマに依存しない固定値） */
export const canvasStyle: JSX.CSSProperties = {
  position: "absolute",
  inset: "0",
  "touch-action": "none",
  cursor: "cell",
};

/**
 * 裏の `<input>` の「初期」スタイル（JSXの `style` 属性用）。
 * 実際の位置・サイズ・見た目（編集中かどうか）は `positionInput()` が
 * `editableInputStyle()` を使って毎回上書きするため、ここは初期値のみでよい。
 */
export function inputBaseStyle(theme: GridTheme): JSX.CSSProperties {
  return {
    position: "absolute",
    "box-sizing": "border-box",
    outline: "none",
    "font-size": `${theme.fontSize}px`,
    "font-family": theme.fontFamily,
    border: "none",
    background: "transparent",
    color: "transparent",
    "caret-color": "transparent",
    padding: "0",
    "pointer-events": "none",
  };
}

/**
 * 裏の `<input>` の、編集中/非編集時それぞれの見た目。
 * `Object.assign(inputEl.style, editableInputStyle(...))` の形で使う想定
 * （CSSStyleDeclaration のプロパティ名なのでキャメルケース）。
 */
export function editableInputStyle(editing: boolean, theme: GridTheme): Partial<CSSStyleDeclaration> {
  if (editing) {
    return {
      background: "#ffffff",
      border: `2px solid ${theme.activeCellBorderColor}`,
      color: theme.textColor,
      caretColor: theme.textColor,
      zIndex: "2",
      padding: "0 5px",
      // 編集中はテキスト選択・カーソル移動のためクリックを受け取る
      pointerEvents: "auto",
    };
  }
  return {
    background: "transparent",
    border: "none",
    color: "transparent",
    caretColor: "transparent",
    zIndex: "0",
    padding: "0",
    // 非編集時はクリックを透過させ、下の canvas がイベントを受け取れるようにする。
    // これが無いと、アクティブセルの上に input が重なったままになり、
    // 同じセルへの2回目のクリック（ダブルクリック判定）が canvas に届かなくなる。
    pointerEvents: "none",
  };
}

/** ドロップダウンの候補一覧を囲む要素のスタイル */
export function dropdownContainerStyle(theme: GridTheme): JSX.CSSProperties {
  return {
    position: "absolute",
    "min-width": "160px",
    "max-height": "220px",
    "overflow-y": "auto",
    background: "#ffffff",
    border: `1px solid ${theme.gridLineColor}`,
    "border-radius": "4px",
    "box-shadow": "0 4px 12px rgba(0, 0, 0, 0.15)",
    "z-index": "10",
    "font-family": theme.fontFamily,
    "font-size": `${theme.fontSize}px`,
  };
}

/** ドロップダウンの「読み込み中…」「該当なし」表示のスタイル */
export const dropdownMessageStyle: JSX.CSSProperties = {
  padding: "6px 10px",
  color: "#888888",
};

/** ドロップダウンの選択肢1件分のスタイル */
export function dropdownItemStyle(theme: GridTheme, highlighted: boolean): JSX.CSSProperties {
  return {
    padding: "6px 10px",
    cursor: "pointer",
    "white-space": "nowrap",
    color: theme.textColor,
    background: highlighted ? theme.headerActiveBackground : "transparent",
    "max-width": "30rem",
    "overflow-x": "hidden"
  };
}

/** 検索バー（グリッドの右上に重ねる）のスタイル */
export function findBarStyle(theme: GridTheme): JSX.CSSProperties {
  return {
    position: "absolute",
    top: "6px",
    // 縦スクロールバー(12px)に重ならないようにする
    right: "20px",
    "z-index": "6",
    display: "flex",
    "align-items": "center",
    gap: "4px",
    padding: "4px 6px",
    background: "#ffffff",
    color: theme.textColor,
    border: `1px solid ${theme.gridLineColor}`,
    "border-radius": "6px",
    "box-shadow": "0 4px 14px rgba(0, 0, 0, 0.2)",
    "font-family": theme.fontFamily,
    "font-size": "12px",
    "max-width": "calc(100% - 28px)",
    "box-sizing": "border-box",
  };
}

/** 検索バーの入力欄。invalid は正規表現が不正なとき */
export function findInputStyle(theme: GridTheme, invalid: boolean): JSX.CSSProperties {
  return {
    width: "180px",
    "min-width": "60px",
    padding: "3px 6px",
    color: theme.textColor,
    background: "#ffffff",
    border: `1px solid ${invalid ? "#cf222e" : theme.gridLineColor}`,
    "border-radius": "4px",
    outline: invalid ? "1px solid #cf222e" : "none",
    "font-family": theme.fontFamily,
    "font-size": "13px",
  };
}

/** 検索バーのボタン。on はオプション（Aa / .*）がオンのとき */
export function findButtonStyle(theme: GridTheme, on = false): JSX.CSSProperties {
  return {
    padding: "2px 7px",
    font: "inherit",
    color: theme.textColor,
    background: on ? theme.headerActiveBackground : "#ffffff",
    border: `1px solid ${on ? theme.activeCellBorderColor : theme.gridLineColor}`,
    "border-radius": "4px",
    cursor: "pointer",
    "line-height": "1.4",
  };
}

/** 「3 / 12」の件数表示 */
export const findCountStyle: JSX.CSSProperties = {
  "min-width": "64px",
  "text-align": "center",
  color: "#6b7280",
  "white-space": "nowrap",
};

/** フィルターメニュー（列ヘッダの下に重ねる）。left / top は画面の左上からの px（fixed。グリッドの枠で切れない） */
export function filterMenuStyle(theme: GridTheme, left: number, top: number, width: number): JSX.CSSProperties {
  return {
    position: "fixed",
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    "z-index": "1000",
    display: "flex",
    "flex-direction": "column",
    gap: "6px",
    padding: "8px",
    background: "#ffffff",
    color: theme.textColor,
    border: `1px solid ${theme.gridLineColor}`,
    "border-radius": "6px",
    "box-shadow": "0 4px 14px rgba(0, 0, 0, 0.2)",
    "font-family": theme.fontFamily,
    "font-size": "12px",
    "box-sizing": "border-box",
  };
}

/** フィルターメニューの値の一覧（スクロールする枠）。maxHeight は画面の下にはみ出さないように呼び出し側で決める */
export function filterListStyle(theme: GridTheme, maxHeight = 220): JSX.CSSProperties {
  return {
    "max-height": `${maxHeight}px`,
    "overflow-y": "auto",
    border: `1px solid ${theme.gridLineColor}`,
    "border-radius": "4px",
    padding: "2px 0",
  };
}

/** フィルターメニューの一覧の1行（チェックボックス・値・件数） */
export function filterItemStyle(theme: GridTheme): JSX.CSSProperties {
  return {
    display: "flex",
    "align-items": "center",
    gap: "6px",
    padding: "2px 8px",
    cursor: "pointer",
    "white-space": "nowrap",
    color: theme.textColor,
    "user-select": "none",
  };
}
