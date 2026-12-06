// Undo/Redo の履歴。編集の差分(EditRecord)だけを持つので、回数に上限がなくてもメモリを食わない。
import { positionAfter, isSamePos } from './pos';
import type { EditKind, EditRecord, Pos } from './types';

/** 連続入力とみなす最大の間隔(ms) */
const GROUP_MS = 1500;

export class UndoHistory {
  private undoStack: EditRecord[] = [];
  private redoStack: EditRecord[] = [];
  /** 直前の編集の種類・終了位置・時刻(連続入力の判定に使う) */
  private lastKind: EditKind | '' = '';
  private lastEnd: Pos | null = null;
  private lastAt = 0;

  get undoCount() { return this.undoStack.length; }
  get redoCount() { return this.redoStack.length; }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.lastKind = '';
    this.lastEnd = null;
  }

  /** ここまでを1つのまとまりとして区切る(次の編集は新しい Undo 単位になる) */
  breakGroup() { this.lastKind = ''; }

  /**
   * 編集を記録する。
   * 連続した1文字入力(typing)・連続した Backspace/Delete(deleting)は直前の記録にまとめる。
   * 区切り: 1.5秒空く / カーソルを動かした / 空白・改行・確定・貼り付け(other)。
   */
  record(edit: EditRecord, kind: EditKind, now = performance.now()) {
    const lastEdit = this.undoStack[this.undoStack.length - 1];
    const merged = !!lastEdit && this.continuesGroup(edit, kind, now) && mergeInto(lastEdit, edit, kind);

    if (merged) {
      lastEdit.cursorAfter = edit.cursorAfter;
    } else {
      this.undoStack.push(edit);
      this.redoStack = [];
    }
    this.lastKind = kind;
    this.lastEnd = edit.cursorAfter;
    this.lastAt = now;
  }

  /** 取り消す操作を返す(呼び出し側が逆の編集を適用する) */
  undo(): EditRecord | undefined {
    const edit = this.undoStack.pop();
    if (!edit) return;
    this.redoStack.push(edit);
    this.breakGroup();
    return edit;
  }

  redo(): EditRecord | undefined {
    const edit = this.redoStack.pop();
    if (!edit) return;
    this.undoStack.push(edit);
    this.breakGroup();
    return edit;
  }

  /** この編集は、直前の編集の続き(同じ種類・カーソルがそのまま・間隔が短い)か */
  private continuesGroup(edit: EditRecord, kind: EditKind, now: number): boolean {
    if (kind === 'other' || kind !== this.lastKind || !this.lastEnd) return false;
    const cursorUntouched = isSamePos(this.lastEnd, edit.cursorBefore);
    const noSelection = isSamePos(edit.anchorBefore, edit.cursorBefore);
    return cursorUntouched && noSelection && now - this.lastAt < GROUP_MS;
  }
}

/** edit を lastEdit に取り込めるなら取り込んで true */
function mergeInto(lastEdit: EditRecord, edit: EditRecord, kind: EditKind): boolean {
  if (kind === 'typing') {
    const isPureInsert = edit.deleted === '' && lastEdit.deleted === '';
    const continuesRight = isSamePos(edit.start, positionAfter(lastEdit.start, lastEdit.inserted));
    if (!isPureInsert || !continuesRight) return false;
    lastEdit.inserted += edit.inserted;
    return true;
  }

  if (kind === 'deleting') {
    const isPureDelete = lastEdit.inserted === '' && edit.inserted === '';
    if (!isPureDelete) return false;

    const isBackspace = !!edit.deleted && isSamePos(positionAfter(edit.start, edit.deleted), lastEdit.start);
    if (isBackspace) { // 直前の削除の左側を消した
      lastEdit.deleted = edit.deleted + lastEdit.deleted;
      lastEdit.start = edit.start;
      return true;
    }
    const isForwardDelete = isSamePos(edit.start, lastEdit.start);
    if (isForwardDelete) { // 直前の削除と同じ位置の右側を消した
      lastEdit.deleted += edit.deleted;
      return true;
    }
  }
  return false;
}
