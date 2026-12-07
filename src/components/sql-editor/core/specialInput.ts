// 特殊入力(「s@」+ Tab など)の展開と、選択範囲の大文字小文字変換。DOM に依存しない純粋な関数。
import { NOT_AFTER_WORD } from './patterns';

/**
 * 特殊入力の定義: 「入力した文字」→「展開後の文字列」。
 * `$0` はカーソルを置く位置(補完のスニペットと同じ記法)。キーは小文字で書く(大文字で打っても展開する)。
 *
 *   s@ [Tab] → '%:1%'   (LIKE 検索用。シングルクォートつき)
 *   d@ [Tab] → %:1%     (LIKE 検索用。クォートなし)
 */
export const SPECIAL_INPUTS: Readonly<Record<string, string>> = {
  's@': "'%:1%'$0",
  'd@': '%:1%$0',
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** カーソル直前が特殊入力で終わっているかを調べる正規表現。「xs@」のように単語の途中なら一致させない */
const SPECIAL_INPUT_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}(${Object.keys(SPECIAL_INPUTS).map(escapeRegExp).join('|')})$`,
  'i',
);

export interface SpecialInputMatch {
  /** 置き換える範囲の長さ(カーソルの直前から数えた、入力済みの「s@」の文字数) */
  length: number;
  /** カーソルまでに入れる文字列 */
  before: string;
  /** カーソルより後ろに入れる文字列 */
  after: string;
}

/** カーソルより前の文字列(その行の先頭から)が特殊入力で終わっていれば、展開内容を返す */
export function matchSpecialInput(textBeforeCursor: string): SpecialInputMatch | null {
  const match = SPECIAL_INPUT_PATTERN.exec(textBeforeCursor);
  if (!match) return null;

  const expansion = SPECIAL_INPUTS[match[1].toLowerCase()];
  const markerIndex = expansion.indexOf('$0');
  if (markerIndex < 0) return { length: match[1].length, before: expansion, after: '' };
  return {
    length: match[1].length,
    before: expansion.slice(0, markerIndex),
    after: expansion.slice(markerIndex + 2),
  };
}

/**
 * 大文字小文字の切り替え。すべて大文字(または英字がない)なら小文字に、それ以外は大文字にする。
 * 「Select」→「SELECT」→「select」→「SELECT」…と繰り返し押せる。
 */
export function toggleCase(text: string): string {
  const upper = text.toUpperCase();
  return text === upper ? text.toLowerCase() : upper;
}
