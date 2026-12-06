// 文書(行の配列)と、履歴に残さない生の編集。
import type { Pos } from './types';
import { LineStates } from './tokenizer';

export class TextDoc {
  lines: string[] = [''];
  /** 行頭時点の「開いた文字列・コメント」の状態キャッシュ */
  readonly states = new LineStates(this);

  setText(text: string) {
    this.lines = text.split('\n');
    this.states.reset();
  }

  getText() {
    return this.lines.join('\n');
  }

  /** start〜end(start <= end)の文字列 */
  rangeText(start: Pos, end: Pos): string {
    const lines = this.lines;
    if (start.line === end.line) return lines[start.line].slice(start.column, end.column);

    const firstLine = lines[start.line].slice(start.column);
    const middleLines = lines.slice(start.line + 1, end.line);
    const lastLine = lines[end.line].slice(0, end.column);
    return [firstLine, ...middleLines, lastLine].join('\n');
  }

  /**
   * start〜end(start <= end)を text に置き換える。挿入後の終端位置と、編集後の該当行を返す。
   * 1行の中の編集は配列を作り直さずにその行だけ書き換える(大きな文書でも軽い)。
   */
  edit(start: Pos, end: Pos, text: string): { end: Pos; inserted: string[] } {
    const lines = this.lines;
    const newLines = text.split('\n');
    const lastIndex = newLines.length - 1;
    const textBefore = lines[start.line].slice(0, start.column);
    const textAfter = lines[end.line].slice(end.column);

    const endColumn = lastIndex > 0
      ? newLines[lastIndex].length
      : textBefore.length + newLines[0].length;

    // 編集前の行頭側と行末側を、挿入テキストの前後にくっつける
    newLines[0] = textBefore + newLines[0];
    newLines[lastIndex] += textAfter;

    const isSingleLineEdit = start.line === end.line && lastIndex === 0;
    if (isSingleLineEdit) {
      lines[start.line] = newLines[0];
    } else {
      this.lines = lines.slice(0, start.line).concat(newLines, lines.slice(end.line + 1));
    }
    this.states.invalidateAfter(start.line);
    return { end: { line: start.line + lastIndex, column: endColumn }, inserted: newLines };
  }
}
