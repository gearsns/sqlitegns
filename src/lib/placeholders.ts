// 前に実行した SELECT の結果表の値を、あとの SQL に埋め込む「%項目名:行番号%」の処理。
//
//   %name:1%   … 直前までの結果表のうち、name 列の 1 行目の値に、実行時に置き換える（行番号は 1 始まり）
//   %:1%       … 項目名を省略すると、左隣の項目名で補う（`name = %:1%` → `name = %name:1%`）
//
// 例:  SELECT id, name FROM users;
//      SELECT * FROM orders WHERE id = %:1%;           -- users の 1 行目の id
//      SELECT * FROM users WHERE name LIKE '%:2%';     -- 2 行目の name
//
// 値は結果表に出た順に「最後に出たもの」が使われる。該当する値が無い（行が足りない・列が無い・NULL）
// ときは、置き換えずにそのまま残す（LIKE '%abc:1%' のような普通の SQL を壊さないため）。

import type { CellValue } from '../components/CanvasTableGrid';
import { blobKey } from './cells';

/** 「%項目名:行番号%」。項目名は英数字と _ */
const PLACEHOLDER_RE = /%(\w+):(\d+)%/g;

/**
 * 項目名の省略形「<項目名> <演算子> ['] %:行番号%」。
 * 演算子は = <> != < > <= >= LIKE NOT LIKE。
 */
const SHORTHAND_RE = /(\w+)(\s*(?:<=|>=|<>|!=|=|<|>|(?:not\s+)?like\b)\s*'?)%:(\d+)%/gi;

const keyOf = (field: string, row: number) => `${field.toUpperCase()}:${row}`;

export interface PlaceholderPlan {
  /** 省略形を「%項目名:行番号%」に直した SQL（文の数・順序は入力と同じ） */
  statements: string[];
  /** 結果表から集めておく値の一覧（キーは「項目名(大文字):行番号」） */
  wanted: Set<string>;
  /** 実行中に集めた値（キーは wanted と同じ） */
  values: Map<string, string>;
  /** 値が BLOB だった項目（キーは wanted と同じ）。BLOB は SQL の文字列にできないので、埋め込もうとしたらエラーにする */
  blobKeys: Set<string>;
}

/** コメント文（#... / REM ...）か */
const isComment = (sql: string) => /^\s*(?:#|REM)/i.test(sql);

/** 実行する文を先に全部調べ、省略形を補い、どの項目・どの行の値が要るかを集める */
export function planPlaceholders(statements: string[]): PlaceholderPlan {
  const wanted = new Set<string>();
  const rewritten = statements.map(sql => {
    if (isComment(sql)) return sql;
    const full = sql.replace(SHORTHAND_RE, (_all, field: string, head: string, row: string) => `${field}${head}%${field}:${row}%`);
    for (const m of full.matchAll(PLACEHOLDER_RE)) {
      wanted.add(keyOf(m[1], Number(m[2])));
    }
    return full;
  });
  return { statements: rewritten, wanted, values: new Map(), blobKeys: new Set() };
}

/**
 * 結果表が出たら、あとで使う値（要るものだけ）を覚える。NULL は覚えない。
 * blobCells は、結果表のうち BLOB だったセルの位置（`blobKey(行, 列)`、0 始まり）。表の値は BLOB を `[BLOB n bytes]` という表示用の文字列にしているので、
 * それを SQL に埋め込んで BLOB 列を文字列で上書きしてしまわないよう、BLOB の項目は覚えずに印だけ付ける。
 */
export function captureResult(plan: PlaceholderPlan, columns: string[], data: CellValue[][], blobCells?: Set<string>): void {
  if (plan.wanted.size === 0) return;
  columns.forEach((column, col) => {
    data.forEach((row, index) => {
      const key = keyOf(column, index + 1);
      if (!plan.wanted.has(key)) return;
      const value = row[col];
      plan.blobKeys.delete(key)
      if (blobCells?.has(blobKey(index, col))) {
        plan.values.delete(key);
        plan.blobKeys.add(key);
      } else if (value === null || value === undefined) {
        plan.values.delete(key); // 新しい結果が NULL なら、古い値は使わない
      } else {
        plan.values.set(key, String(value));
      }
    });
  });
}

/**
 * 「%項目名:行番号%」を、覚えておいた値に置き換える。値が無いものはそのまま残す。
 * 直前が ' のとき（'%name:1%' のような文字列リテラルの中）は、値の ' を '' にして SQL を壊さないようにする。
 */
export function resolvePlaceholders(sql: string, plan: PlaceholderPlan): string {
  if (plan.values.size === 0 && plan.blobKeys.size === 0) return sql;
  return sql.replace(PLACEHOLDER_RE, (all, field: string, row: string, offset: number, whole: string) => {
    const key = keyOf(field, Number(row));
    if (plan.blobKeys.has(key)) {
      throw new Error(`${all} は BLOB の値なので、SQL には埋め込めません（BLOB を別の列へ移すときは、INSERT ... SELECT や UPDATE の副問い合わせで書いてください）`);
    }
    const value = plan.values.get(key);
    if (value === undefined) return all;
    return whole[offset - 1] === "'" ? value.replace(/'/g, "''") : value;
  });
}
