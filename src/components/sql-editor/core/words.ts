// 単語・文字種まわりの純粋な関数。
import { WORD_CHAR } from './patterns';

/** 単語の判定に使う、カーソルの前後の範囲(巨大な1行でも重くならないように) */
const WORD_SEARCH_RADIUS = 200;

/** 位置 column にある単語の範囲 [開始, 終了)。日本語は Intl.Segmenter、使えなければ文字種のまとまりで判定 */
export function wordRangeAt(text: string, column: number): [number, number] {
  if (!text) return [0, 0];
  column = Math.min(column, text.length - 1);
  return segmenterWordRange(text, column) ?? sameCharClassRange(text, column);
}

function segmenterWordRange(text: string, column: number): [number, number] | null {
  const Segmenter = (Intl as any).Segmenter;
  if (!Segmenter) return null;

  const windowStart = Math.max(0, column - WORD_SEARCH_RADIUS);
  const windowText = text.slice(windowStart, column + WORD_SEARCH_RADIUS);
  for (const segment of new Segmenter('ja', { granularity: 'word' }).segment(windowText)) {
    const start = windowStart + segment.index;
    const end = start + segment.segment.length;
    if (column >= start && column < end) return [start, end];
  }
  return null;
}

/** 文字種: 0 = その他(記号など)、1 = 英数字、2 = ひらがな、3 = カタカナ、4 = 漢字、5 = 空白 */
function charClass(char: string): number {
  if (/\w/.test(char)) return 1;
  if (/[\u3040-\u309f]/.test(char)) return 2;
  if (/[\u30a0-\u30ff\u31f0-\u31ff]/.test(char)) return 3;
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(char)) return 4;
  if (/\s/.test(char)) return 5;
  return 0;
}

/** column の文字と同じ文字種が続く範囲 */
function sameCharClassRange(text: string, column: number): [number, number] {
  const targetClass = charClass(text[column]);
  let start = column;
  let end = column + 1;
  while (start > 0 && charClass(text[start - 1]) === targetClass) start--;
  while (end < text.length && charClass(text[end]) === targetClass) end++;
  return [start, end];
}

/** 全角の英数記号だけの文字列を半角にする(日本語を含むときや全角スペースはそのまま) */
export function fullToHalfAscii(text: string): string {
  const isAllFullWidthAscii = /^[\uFF01-\uFF5E]+$/.test(text);
  if (!isAllFullWidthAscii) return text;
  return text.replace(/[\uFF01-\uFF5E]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xFEE0));
}

const TRAILING_WORD = new RegExp(WORD_CHAR + '*$');

/** カーソル直前の識別子(補完の入力済み部分) */
export const wordBefore = (line: string, column: number) =>
  TRAILING_WORD.exec(line.slice(0, column))![0];

const WORD_CHAR_ONLY = new RegExp('^' + WORD_CHAR + '$');

/** column にカーソルがあるときの識別子の範囲 [開始, 終了)。語の途中でも語の直後でもよい。識別子がなければ null */
export function identifierRangeAt(line: string, column: number): [number, number] | null {
  let start = column;
  let end = column;
  while (start > 0 && WORD_CHAR_ONLY.test(line[start - 1])) start--;
  while (end < line.length && WORD_CHAR_ONLY.test(line[end])) end++;
  return start === end ? null : [start, end];
}

// ---- カーソルの単語移動(Ctrl+←/→、Ctrl+Backspace/Delete) ----

type WordCategory = 'space' | 'word' | 'symbol';
interface WordSegment { start: number; end: number; category: WordCategory }

/**
 * column の前後を、空白・単語・記号の区切りに分ける(VS Code と同じく、記号の連続は1つのまとまり)。
 * 日本語は Intl.Segmenter で「データベース|接続」のように分け、使えなければ文字種のまとまりで分ける。
 */
function wordSegments(text: string, column: number): WordSegment[] {
  const windowStart = Math.max(0, column - WORD_SEARCH_RADIUS);
  const windowText = text.slice(windowStart, column + WORD_SEARCH_RADIUS);
  const raw: WordSegment[] = [];

  const Segmenter = (Intl as any).Segmenter;
  if (Segmenter) {
    for (const part of new Segmenter('ja', { granularity: 'word' }).segment(windowText)) {
      const start = windowStart + part.index;
      if (!part.isWordLike) {
        raw.push({ start, end: start + part.segment.length, category: /^\s+$/.test(part.segment) ? 'space' : 'symbol' });
        continue;
      }
      // Segmenter は `a.b` や `1,000` を1語にするが、エディタでは記号で区切りたいので分け直す
      for (const piece of part.segment.matchAll(/[\w\u0080-\uffff]+|[^\w\u0080-\uffff\s]+|\s+/g)) {
        const pieceStart = start + piece.index!;
        const category: WordCategory = /^\s/.test(piece[0]) ? 'space' : /^[\w\u0080-\uffff]/.test(piece[0]) ? 'word' : 'symbol';
        raw.push({ start: pieceStart, end: pieceStart + piece[0].length, category });
      }
    }
  } else {
    let start = 0;
    for (let index = 1; index <= windowText.length; index++) {
      const isBoundary = index === windowText.length || charClass(windowText[index]) !== charClass(windowText[start]);
      if (!isBoundary) continue;
      const cls = charClass(windowText[start]);
      raw.push({ start: windowStart + start, end: windowStart + index, category: cls === 5 ? 'space' : cls === 0 ? 'symbol' : 'word' });
      start = index;
    }
  }

  // 空白と記号は、続く限り1つにまとめる(単語は、隣り合っていてもそのまま分けておく)
  const merged: WordSegment[] = [];
  for (const segment of raw) {
    const last = merged[merged.length - 1];
    if (last && last.category === segment.category && segment.category !== 'word') last.end = segment.end;
    else merged.push({ ...segment });
  }
  return merged;
}

/** Ctrl+← の行内の移動先。空白を飛ばして、その手前の単語(記号)の先頭へ。行頭なら 0 */
export function wordStartBefore(text: string, column: number): number {
  if (column <= 0) return 0;
  const segments = wordSegments(text, column);
  let index = segments.findIndex(segment => segment.start < column && column <= segment.end);
  if (index < 0) return column;
  if (segments[index].category === 'space' && index > 0) index--;
  return segments[index].start;
}

/** Ctrl+→ の行内の移動先。空白を飛ばして、その先の単語(記号)の末尾へ。行末なら text.length */
export function wordEndAfter(text: string, column: number): number {
  if (column >= text.length) return text.length;
  const segments = wordSegments(text, column);
  let index = segments.findIndex(segment => segment.start <= column && column < segment.end);
  if (index < 0) return column;
  if (segments[index].category === 'space' && index < segments.length - 1) index++;
  return segments[index].end;
}
