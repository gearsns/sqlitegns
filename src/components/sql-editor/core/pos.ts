// 位置(Pos)まわりの小さな関数。
import type { Pos } from './types';

export const isSamePos = (first: Pos, second: Pos) =>
  first.line === second.line && first.column === second.column;

/** 2つの位置を、文書の先頭に近い方 → 遠い方の順に並べる */
export function orderPositions(first: Pos, second: Pos): [Pos, Pos] {
  const firstComesFirst =
    first.line < second.line || (first.line === second.line && first.column <= second.column);
  return firstComesFirst ? [first, second] : [second, first];
}

/** 位置 start から文字列 text を書いたときの終端位置 */
export function positionAfter(start: Pos, text: string): Pos {
  const textLines = text.split('\n');
  const lastLineIndex = textLines.length - 1;
  const isMultiLine = lastLineIndex > 0;
  return {
    line: start.line + lastLineIndex,
    column: isMultiLine ? textLines[lastLineIndex].length : start.column + text.length,
  };
}
