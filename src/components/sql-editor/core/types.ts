// エディタ全体で共有する型。

/** 文書内の位置。line = 行(0始まり)、column = 桁(0始まり・UTF-16 単位) */
export interface Pos {
  line: number;
  column: number;
}

/** 補完候補の種類 */
export type ItemKind = 'table' | 'column' | 'keyword' | 'function' | 'snippet';

export interface Column {
  name: string;
  type: string;
}

export interface Table {
  name: string;
  detail?: string;
  /** 取得済みならカラム一覧(未取得は undefined) */
  columns?: Column[];
}

/** 補完候補 */
export interface CompletionItem {
  /** 表示名 */
  label: string;
  /** 挿入する文字列。`$0` があればそこにカーソルを置く */
  insert: string;
  kind: ItemKind;
  detail?: string;
  /** 絞り込みに使う文字列(省略時は label) */
  filterKey?: string;
  /** 並べ替え用(小さいほど上) */
  score?: number;
  /** 同じ一致度のときの優先度(小さいほど上。省略時は 100) */
  priority?: number;
  /** 文頭でしか意味がないスニペット(WITH / SELECT / INSERT / UPDATE) */
  startOnly?: boolean;
}

/** トークンの種類。描画時の色に対応する */
export type TokenKind =
  | 'plain' | 'comment' | 'string' | 'column' | 'number'
  | 'keyword' | 'function' | 'table' | 'whitespace';

/** 行の中の範囲 [start, end) と、その種類 */
export interface Token {
  start: number;
  end: number;
  kind: TokenKind;
}

/** FROM / JOIN で参照されているテーブルとそのエイリアス */
export interface TableRef {
  alias: string;
  table: Table;
}

/** 編集の種類。typing / deleting は連続すると Undo を1回にまとめる */
export type EditKind = 'typing' | 'deleting' | 'other';

/**
 * Undo/Redo の1操作。
 * 「start から deleted を削除して inserted を挿入した」という差分と、そのときのカーソル。
 */
export interface EditRecord {
  start: Pos;
  deleted: string;
  inserted: string;
  /** 編集前のカーソルと選択の起点 */
  cursorBefore: Pos;
  anchorBefore: Pos;
  /** 編集後のカーソル */
  cursorAfter: Pos;
}
