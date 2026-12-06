// 検索・置換のエンジン。画面に依存しない純粋な関数だけで作ってある(1行の中の一致のみ対象)。
import { WORD_CHAR } from './patterns';
import { orderPositions } from './pos';
import type { Pos } from './types';

export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** [行, 開始桁, 終了桁(含まない)] */
export type Match = [line: number, start: number, end: number];

/** 件数を数えるときの上限(巨大な文書で固まらないように) */
export const MAX_MATCHES = 100000;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 入力とオプションから正規表現を作る。空なら regex = null、正規表現が不正なら invalid = true */
export function compileQuery(query: string, options: FindOptions): { regex: RegExp | null; invalid: boolean } {
  if (!query) return { regex: null, invalid: false };
  try {
    let source = options.regex ? query : escapeRegExp(query);
    if (options.wholeWord) {
      source = `(?<!${WORD_CHAR})(?:${source})(?!${WORD_CHAR})`;
    }
    const regex = new RegExp(source, options.caseSensitive ? 'g' : 'gi');
    return { regex, invalid: false };
  } catch {
    return { regex: null, invalid: true };
  }
}

/** 空文字にマッチする一致は無視して、1行内の一致を順に返す */
function* eachMatch(line: string, regex: RegExp, from = 0): Generator<RegExpExecArray> {
  regex.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line))) {
    if (!match[0].length) {
      regex.lastIndex++; // 空一致で止まらないよう1文字進める
      continue;
    }
    yield match;
  }
}

/** 全行の一致位置を集める(MAX_MATCHES で打ち切り) */
export function scanMatches(lines: string[], regex: RegExp): { matches: Match[]; capped: boolean } {
  const matches: Match[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (!line) continue;
    for (const match of eachMatch(line, regex)) {
      matches.push([lineIndex, match.index, match.index + match[0].length]);
      if (matches.length >= MAX_MATCHES) return { matches, capped: true };
    }
  }
  return { matches, capped: false };
}

/** 1行の中の一致(ハイライト用。limit 件まで) */
export function matchesInLine(line: string, regex: RegExp, limit = 200): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of eachMatch(line, regex)) {
    ranges.push([match.index, match.index + match[0].length]);
    if (ranges.length >= limit) break;
  }
  return ranges;
}

/** 選択範囲がちょうど一致の1つなら、その番号(1始まり)。違えば 0。matches は行・桁順 */
export function matchIndex(matches: Match[], selStart: Pos, selEnd: Pos): number {
  if (selStart.line !== selEnd.line) return 0;
  const startColumn = Math.min(selStart.column, selEnd.column);
  const endColumn = Math.max(selStart.column, selEnd.column);

  // 行・桁順に並んでいるので二分探索できる
  let low = 0;
  let high = matches.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [line, start, end] = matches[mid];
    if (line === selStart.line && start === startColumn && end === endColumn) return mid + 1;

    const isBeforeSelection = line < selStart.line || (line === selStart.line && start < startColumn);
    if (isBeforeSelection) low = mid + 1;
    else high = mid - 1;
  }
  return 0;
}

/**
 * 選択 selection の次(direction = 1)/前(-1)の一致を探す。端では折り返す。見つからなければ null。
 * inclusive = true なら、現在の選択の先頭から探す(入力しながらの絞り込み用)。
 */
export function findNext(
  lines: string[],
  regex: RegExp,
  selection: [Pos, Pos],
  direction: 1 | -1,
  inclusive = false,
): Match | null {
  const [selStart, selEnd] = selection;
  const lineCount = lines.length;
  const origin = direction > 0 ? (inclusive ? selStart : selEnd) : selStart;

  // origin の行から始めて、端で折り返しながら全行(+出発行をもう一度)を調べる
  for (let offset = 0; offset <= lineCount; offset++) {
    const isOriginLine = offset === 0;
    const lineForward = (origin.line + offset) % lineCount;
    const lineBackward = (((origin.line - offset) % lineCount) + lineCount) % lineCount; // 負にならないよう補正
    const match = direction > 0
      ? firstMatchAfter(lines, regex, lineForward, isOriginLine ? origin.column : 0)
      : lastMatchBefore(lines, regex, lineBackward, isOriginLine ? origin.column : Infinity);
    if (match) return match;
  }
  return null;
}

/** lineIndex 行で、column 以降の最初の一致 */
function firstMatchAfter(lines: string[], regex: RegExp, lineIndex: number, column: number): Match | null {
  const line = lines[lineIndex];
  if (!line) return null;
  for (const match of eachMatch(line, regex, column)) {
    return [lineIndex, match.index, match.index + match[0].length];
  }
  return null;
}

/** lineIndex 行で、終端が column 以下の最後の一致(column = Infinity なら行全体から) */
function lastMatchBefore(lines: string[], regex: RegExp, lineIndex: number, column: number): Match | null {
  const line = lines[lineIndex];
  if (!line) return null;
  let last: [number, number] | null = null;
  for (const match of eachMatch(line, regex)) {
    const matchEnd = match.index + match[0].length;
    if (matchEnd > column) break; // 現在位置より後ろは対象外
    last = [match.index, matchEnd];
  }
  return last && [lineIndex, last[0], last[1]];
}

/** 置換文字列の $& と $1 〜 $99、$$ を展開する(正規表現モード用) */
export function expandReplacement(match: RegExpExecArray, replacement: string): string {
  return replacement.replace(/\$(\$|&|\d{1,2})/g, (_whole, token: string) => {
    if (token === '$') return '$';
    if (token === '&') return match[0];
    return match[Number(token)] ?? ''; // $1 〜 $99
  });
}

/** 選択範囲が一致そのものなら、置換後の文字列を返す。そうでなければ null */
export function replacementAt(
  lines: string[],
  regex: RegExp,
  from: Pos,
  to: Pos,
  replacement: string,
  regexMode: boolean,
): string | null {
  const [start, end] = orderPositions(from, to);
  if (start.line !== end.line || start.column === end.column) return null;

  regex.lastIndex = start.column;
  const match = regex.exec(lines[start.line]);
  const selectionIsMatch = !!match && match.index === start.column && match[0].length === end.column - start.column;
  if (!selectionIsMatch) return null;
  return regexMode ? expandReplacement(match, replacement) : replacement;
}

/**
 * すべて置換した結果を返す。変更のある最初の行〜最後の行を1つの文字列にまとめるので、
 * 呼び出し側は1回の replace で適用できる(Undo も1回分)。一致がなければ null。
 */
export function replaceAllLines(
  lines: string[],
  regex: RegExp,
  replacement: string,
  regexMode: boolean,
): { startLine: number; endLine: number; text: string; count: number } | null {
  const changedLines = new Map<number, string>();
  let firstLine = -1;
  let lastLine = -1;
  let count = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (!line) continue;

    regex.lastIndex = 0;
    const found = line.match(regex);
    if (!found) continue;
    count += found.length;

    regex.lastIndex = 0;
    // 通常モードでは $ を特別扱いしないよう、関数で置換する
    const replaced = regexMode ? line.replace(regex, replacement) : line.replace(regex, () => replacement);
    changedLines.set(lineIndex, replaced);

    if (firstLine < 0) firstLine = lineIndex;
    lastLine = lineIndex;
  }
  if (!count) return null;

  // 変更のない行(間の行)は元のまま、1つの文字列にまとめる
  const segment: string[] = [];
  for (let lineIndex = firstLine; lineIndex <= lastLine; lineIndex++) {
    segment.push(changedLines.get(lineIndex) ?? lines[lineIndex]);
  }
  return { startLine: firstLine, endLine: lastLine, text: segment.join('\n'), count };
}
