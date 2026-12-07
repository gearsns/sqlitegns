// SQL の字句解析(色分け用)と、複数行にまたがる文字列・コメントの状態管理。
// DOM に依存しない純粋な関数群。
import { KEYWORD_SET } from './constants';
import {
  BLOCK_COMMENT, DOLLAR_TAG, LINE_COMMENT, NOT_AFTER_WORD,
  QUOTED_NAME, REM_COMMENT, SINGLE_QUOTED, WORD_START,
} from './patterns';
import type { Token, TokenKind } from './types';

/** スキーマ由来の名前(テーブル・カラム)の判定。色分けだけに使う。引数は小文字 */
export interface NameLookup {
  isTable(lower: string): boolean;
  isColumn(lower: string): boolean;
}

/** これより長い行は色分けしない(巨大な1行で固まらないように) */
const MAX_TOKENIZE_LENGTH = 3000;

/**
 * 1行を左から順にトークンに分ける正規表現。上のものから優先して一致する。
 * 名前つきグループ(comment, string, …)のどれに一致したかで種類を決める。
 */
const TOKEN_PATTERN = new RegExp([
  `(?<comment>${REM_COMMENT}|${LINE_COMMENT}|${BLOCK_COMMENT})`,
  `(?<string>${SINGLE_QUOTED})`,
  `(?<quotedName>${QUOTED_NAME})`,
  String.raw`(?<number>\d+(?:\.\d+)?)`,
  `(?<word>${WORD_START}[\\w\\u0080-\\uffff$]*)`,
  String.raw`(?<space>\s+)`,
  // ドル引用: $tag$ ... $tag$(同じタグで閉じる。閉じがなければ末尾まで)
  `(?<dollarQuoted>${NOT_AFTER_WORD}(?<dollarTag>${DOLLAR_TAG})[\\s\\S]*?(?:\\k<dollarTag>|$))`,
  String.raw`(?<other>[\s\S])`,
].join('|'), 'g');

/**
 * 複数行にまたがる文字列・コメントを見つけるための正規表現。
 * 行コメントとバッククォートの名前は、その中の引用符を読み飛ばすために含めてある。
 */
const OPENING_PATTERN = new RegExp(
  [REM_COMMENT, LINE_COMMENT, String.raw`\/\*`, `'`, `"`, '`[^`]*`?', NOT_AFTER_WORD + DOLLAR_TAG].join('|'),
  'g',
);

/**
 * 行をまたいで「開いたまま」になっている区切りを表す状態。
 *   ''      … 開いていない
 *   '/*'    … 複数行コメント
 *   "'"     … 文字列
 *   '"'     … 引用符つきの名前
 *   '$tag$' … ドル引用($$ も含む)
 */
type OpenState = string;

/** 開いている区切り openState の「閉じ」を from 以降で探し、閉じの直後の位置を返す(なければ -1) */
export function findClosingEnd(text: string, openState: OpenState, from: number): number {
  const isQuote = openState === "'" || openState === '"';
  if (isQuote) return findClosingQuote(text, openState, from);

  const closer = openState === '/*' ? '*/' : openState;
  const index = text.indexOf(closer, from);
  return index < 0 ? -1 : index + closer.length;
}

/** 引用符 quote の閉じを探す。連続した引用符('' や "")はエスケープなので読み飛ばす */
function findClosingQuote(text: string, quote: string, from: number): number {
  let searchFrom = from;
  for (;;) {
    const index = text.indexOf(quote, searchFrom);
    if (index < 0) return -1;
    const isEscaped = text[index + 1] === quote;
    if (!isEscaped) return index + 1;
    searchFrom = index + 2;
  }
}

/** position 以降で最初に見つかる「文字列・コメントの開き」。なければ null */
function findNextOpening(text: string, position: number): { state: OpenState; end: number } | null {
  OPENING_PATTERN.lastIndex = position;
  let match: RegExpExecArray | null;
  while ((match = OPENING_PATTERN.exec(text))) {
    const matched = match[0];
    const isOpening = matched === '/*' || matched === "'" || matched === '"' || matched[0] === '$';
    if (isOpening) return { state: matched, end: match.index + matched.length };
    // 行コメントやバッククォートの名前は、その中を読み飛ばして次へ
  }
  return null;
}

/** 行頭の状態 state で text を読み終えたときの状態(次の行の行頭状態) */
export function stateAtEnd(text: string, state: OpenState): OpenState {
  // 区切りになりうる文字が1つもなければ、読まずに済ませる
  if (!state && !/['"$]|\/\*/.test(text)) return '';

  let position = 0;
  for (;;) {
    if (state) {
      const closeEnd = findClosingEnd(text, state, position);
      if (closeEnd < 0) return state; // 行末まで閉じられなかった
      position = closeEnd;
      state = '';
    } else {
      const opening = findNextOpening(text, position);
      if (!opening) return '';
      state = opening.state;
      position = opening.end;
    }
  }
}

/** 前の行から続いている区切りは、閉じるまでを1つのトークンとして扱う。その種類 */
function continuedKind(state: OpenState): TokenKind {
  if (state === '/*') return 'comment';
  if (state === '"') return 'column';
  return 'string';
}

/** 識別子らしい語の種類(キーワード・関数・カラム・テーブル・その他) */
function classifyWord(text: string, start: number, end: number, names?: NameLookup): TokenKind {
  const word = text.slice(start, end).toLowerCase();
  const afterDot = text[start - 1] === '.'; // u.name の name など

  if (!afterDot && KEYWORD_SET.has(word)) return 'keyword';
  if (/^\s*\(/.test(text.slice(end, end + 4))) return 'function'; // 直後が ( なら関数呼び出し
  if (afterDot || names?.isColumn(word)) return 'column';
  if (names?.isTable(word)) return 'table';
  return 'plain';
}

/**
 * 1行をトークンに分ける。state は行頭時点の状態(前の行から続く文字列・コメント)。
 * names を渡すと、スキーマにあるテーブル・カラムも色分けする。
 */
export function tokenize(text: string, state: OpenState = '', names?: NameLookup): Token[] {
  if (text.length > MAX_TOKENIZE_LENGTH) {
    return [{ start: 0, end: text.length, kind: state ? continuedKind(state) : 'plain' }];
  }

  const tokens: Token[] = [];
  TOKEN_PATTERN.lastIndex = 0;

  if (state) {
    const closeEnd = findClosingEnd(text, state, 0);
    const continuedEnd = closeEnd < 0 ? text.length : closeEnd;
    tokens.push({ start: 0, end: continuedEnd, kind: continuedKind(state) });
    TOKEN_PATTERN.lastIndex = continuedEnd;
  }

  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    const found = match.groups!;

    let kind: TokenKind = 'plain';
    if (found.comment) kind = 'comment';
    else if (found.string || found.dollarQuoted) kind = 'string';
    else if (found.quotedName) kind = 'column';
    else if (found.number) kind = 'number';
    else if (found.space) kind = 'whitespace';
    else if (found.word) kind = classifyWord(text, start, end, names);

    tokens.push({ start, end, kind });
  }
  return tokens;
}

/**
 * 各行の「行頭時点の状態」をキャッシュする。
 * 編集した行より後ろだけ無効にするので、大きな文書でも編集のたびに全行を読み直さない。
 */
export class LineStates {
  private cache: OpenState[] = [];

  constructor(private doc: { lines: string[] }) {}

  /** lineIndex 行目の行頭時点の状態 */
  at(lineIndex: number): OpenState {
    const cache = this.cache;
    if (!cache.length) cache.push('');
    while (cache.length <= lineIndex) {
      const previousLine = cache.length - 1;
      cache.push(stateAtEnd(this.doc.lines[previousLine], cache[previousLine]));
    }
    return cache[lineIndex];
  }

  /** line 行より後ろの状態を捨てる(line 行自身の行頭状態は変わらない) */
  invalidateAfter(line: number) {
    this.cache.length = Math.min(this.cache.length, line + 1);
  }

  reset() {
    this.cache.length = 0;
  }
}

/**
 * prefix の末尾が、コメントや文字列('...' と $$...$$)の中かどうか。
 * "..." は引用符つき識別子なので対象外。startState は prefix の行頭時点の状態。
 */
export function inLiteral(prefix: string, startState: OpenState): boolean {
  const endState = stateAtEnd(prefix, startState);
  if (endState && endState !== '"') return true;

  const isLineComment = (token: Token) =>
    token.kind === 'comment' &&
    (prefix.startsWith('--', token.start) || prefix[token.start] === '#' || /^[ \t]*rem(?=\s|$)/i.test(prefix.slice(token.start)));
  return tokenize(prefix, startState).some(isLineComment);
}

/** 行内の「本物の」セミコロンの位置(文字列・コメント・$$ の中は除く) */
export function semicolonsIn(line: string, startState: OpenState): number[] {
  const positions: number[] = [];
  if (line.indexOf(';') < 0) return positions;

  for (const token of tokenize(line, startState)) {
    const isSingleSemicolon = token.kind === 'plain' && token.end - token.start === 1 && line[token.start] === ';';
    if (isSingleSemicolon) positions.push(token.start);
  }
  return positions;
}
