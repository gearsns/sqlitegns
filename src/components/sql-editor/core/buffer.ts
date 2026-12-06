// 文書 + カーソル/選択 + 履歴をまとめたもの。DOM に依存しないので単体でテストできる。
import { TextDoc } from './doc';
import { UndoHistory } from './history';
import { positionAfter, orderPositions, isSamePos } from './pos';
import type { EditKind, Pos } from './types';

/** 編集が行われたことの通知。inserted は編集後の該当行(幅の再計算などに使う) */
export interface EditEvent {
  from: Pos;
  inserted: string[];
}

export class TextBuffer {
  readonly doc = new TextDoc();
  readonly history = new UndoHistory();
  /** カーソル位置と、選択の起点(anchor)。選択がなければ同じ位置 */
  cursor: Pos = { line: 0, column: 0 };
  anchor: Pos = { line: 0, column: 0 };
  /** 編集(Undo/Redo を含む)のたびに呼ばれる */
  onEdit?: (event: EditEvent) => void;
  /** setText で文書全体が入れ替わったときに呼ばれる */
  onReset?: () => void;

  get lines() { return this.doc.lines; }
  getText() { return this.doc.getText(); }

  setText(text: string) {
    this.doc.setText(text);
    this.cursor = this.anchor = { line: 0, column: 0 };
    this.history.clear();
    this.onReset?.();
  }

  /** 選択範囲(先頭, 末尾) */
  selection(): [Pos, Pos] { return orderPositions(this.anchor, this.cursor); }
  hasSelection() { return !isSamePos(this.anchor, this.cursor); }

  selectedText() {
    const [start, end] = this.selection();
    return this.doc.rangeText(start, end);
  }

  /** from〜to を text に置き換えて履歴に残す。カーソルは挿入の終端へ移る */
  replace(from: Pos, to: Pos, text: string, kind: EditKind = 'other') {
    const [start, end] = orderPositions(from, to);

    // 1文字ずつの入力だけを「連続入力」として扱う。空白・改行・複数文字は区切りにする
    const isSingleVisibleChar = /^\S$/.test(text);
    if (kind === 'typing' && !isSingleVisibleChar) kind = 'other';

    const cursorBefore = this.cursor;
    const anchorBefore = this.anchor;
    const deleted = this.doc.rangeText(start, end);

    const { end: cursorAfter, inserted } = this.doc.edit(start, end, text);
    this.history.record(
      { start, deleted, inserted: text, cursorBefore, anchorBefore, cursorAfter },
      kind,
    );
    this.cursor = this.anchor = cursorAfter;
    this.onEdit?.({ from: start, inserted });
  }

  /** 選択範囲(なければカーソル位置)に挿入する */
  insert(text: string, kind: EditKind = 'other') {
    this.replace(this.anchor, this.cursor, text, kind);
  }

  undo(): boolean {
    const edit = this.history.undo();
    if (!edit) return false;

    // 「inserted を入れた」を取り消す = その範囲を deleted に戻す
    const insertedEnd = positionAfter(edit.start, edit.inserted);
    const { inserted } = this.doc.edit(edit.start, insertedEnd, edit.deleted);
    this.cursor = edit.cursorBefore;
    this.anchor = edit.anchorBefore;
    this.onEdit?.({ from: edit.start, inserted });
    return true;
  }

  redo(): boolean {
    const edit = this.history.redo();
    if (!edit) return false;

    // 「deleted を消した」をやり直す = その範囲を inserted に置き換える
    const deletedEnd = positionAfter(edit.start, edit.deleted);
    const { inserted } = this.doc.edit(edit.start, deletedEnd, edit.inserted);
    this.cursor = this.anchor = edit.cursorAfter;
    this.onEdit?.({ from: edit.start, inserted });
    return true;
  }
}
