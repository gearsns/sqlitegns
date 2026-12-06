// 補完ポップアップの制御: いつ出すか・古い応答の破棄・キー操作・確定。
// 候補の中身は core/completion.ts、見た目は view/popup.ts が担当する。
import type { TextBuffer } from '../core/buffer';
import { isInLiteral, suggest, type CompletionRequest } from '../core/completion';
import type { SchemaCache } from '../core/schema';
import type { CompletionItem, Pos } from '../core/types';
import { wordBefore } from '../core/words';
import { CompletionPopup, type Anchor } from '../view/popup';
import { GUTTER } from '../view/renderer';

export interface CompletionHost {
  readonly buffer: TextBuffer;
  readonly schema: SchemaCache;
  /** IME で変換中か(変換中は補完を出さない) */
  isComposing(): boolean;
  /** 文に書かれていなくても補完の対象にするテーブル名(なければ undefined) */
  implicitTable(): string | undefined;
  /** 位置 from の文字の画面上の位置(ホスト要素内のピクセル) */
  anchorOf(from: Pos): Anchor;
  hostSize(): { w: number; h: number };
  /** 編集後の共通処理(カーソルを見える位置へ・再描画) */
  afterEdit(): void;
}

/** サーバーの応答がこれより遅いときだけ「読み込み中…」を出す(ms) */
const LOADING_MESSAGE_DELAY_MS = 150;
/** 取得失敗のメッセージを出しておく時間(ms) */
const ERROR_MESSAGE_MS = 2000;
/** ポップアップに並べる候補の最大数 */
const MAX_ITEMS = 60;

export class CompletionController {
  private popup: CompletionPopup;
  /** リクエスト番号。新しい要求や close のたびに進めて、古い応答を捨てる */
  private latestRequestId = 0;
  /** 確定時に置き換える範囲の開始位置と、入力済みの語(小文字) */
  private from: Pos = { line: 0, column: 0 };
  private query = '';
  private disposed = false;

  constructor(private host: CompletionHost, container: HTMLElement) {
    this.popup = new CompletionPopup(container, item => this.accept(item));
  }

  get hasItems() { return this.popup.hasItems; }

  /**
   * 候補を出す。force = true は Ctrl+Space(場所を問わず出す)、
   * false は自動表示(コメント・文字列の中では出さない)。
   */
  async trigger(force: boolean) {
    if (this.disposed || this.host.isComposing()) return;

    const buffer = this.host.buffer;
    const inLiteral = !force && isInLiteral(this.request());
    if (buffer.hasSelection() || inLiteral) {
      this.close();
      return;
    }

    const requestId = ++this.latestRequestId;
    const isLatest = () => requestId === this.latestRequestId;

    const { cursor } = buffer;
    const typedWord = wordBefore(buffer.lines[cursor.line], cursor.column);
    this.from = { line: cursor.line, column: cursor.column - typedWord.length };

    const loadingTimer = setTimeout(() => {
      if (isLatest() && !this.popup.hasItems) {
        this.popup.message('読み込み中…');
        this.reposition();
      }
    }, LOADING_MESSAGE_DELAY_MS);

    try {
      const result = await suggest(this.request(), force);
      if (!isLatest()) return; // 古い応答は破棄
      if (!result || !result.items.length) {
        this.close();
        return;
      }
      this.from = result.from;
      this.query = result.query;
      this.popup.show(result.items.slice(0, MAX_ITEMS));
      this.reposition();
    } catch {
      if (isLatest()) this.showError(isLatest);
    } finally {
      clearTimeout(loadingTimer);
    }
  }

  close() {
    this.latestRequestId++;
    this.popup.hide();
  }

  /** 描画のたびに呼ぶ(スクロールしても候補がカーソルについてくる) */
  reposition() {
    if (!this.popup.visible) return;
    this.popup.place(this.host.anchorOf(this.from), this.host.hostSize(), GUTTER);
  }

  /**
   * キー入力を処理する。処理したら true(呼び出し側はそれ以上処理しない)。
   *  ↑↓ = 選択 / Tab = 確定 / Enter = 確定(入力済みと同じ語なら閉じて通常の改行へ) / Esc = 閉じる
   */
  handleKey(event: KeyboardEvent, key: string): boolean {
    const popup = this.popup;
    if (!popup.hasItems) return false;

    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      popup.move(key === 'ArrowDown' ? 1 : -1);
      return true;
    }

    const item = popup.current()!;
    const alreadyTyped = item.label.toLowerCase() === this.query;
    if (key === 'Tab' || (key === 'Enter' && !alreadyTyped)) {
      event.preventDefault();
      this.accept(item);
      return true;
    }
    if (key === 'Enter') {
      this.close(); // 入力済みと同じ語: 閉じるだけで、Enter は通常の改行として処理させる
    }
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return true;
    }
    return false;
  }

  /** 候補を確定する。$0 があればそこにカーソルを置き、「名前.」なら続けてカラム候補を出す */
  accept(item: CompletionItem) {
    const buffer = this.host.buffer;
    const start = this.from;
    const markerIndex = item.insert.indexOf('$0');
    const text = markerIndex < 0 ? item.insert : item.insert.replace('$0', '');

    // すでに同じ文字が入力済みなら編集しない(Undo に残さない)
    const typedText = start.line === buffer.cursor.line
      ? buffer.lines[start.line].slice(start.column, buffer.cursor.column)
      : null;
    if (typedText !== text) buffer.replace(start, buffer.cursor, text);

    if (markerIndex >= 0) {
      buffer.cursor = buffer.anchor = positionOfMarker(start, item.insert.slice(0, markerIndex));
    }
    this.close();
    this.host.afterEdit();
    if (item.insert.endsWith('.')) void this.trigger(true);
  }

  dispose() {
    this.disposed = true;
    this.latestRequestId++;
    this.popup.remove();
  }

  /** 取得に失敗したことを少しの間だけ表示して閉じる */
  private showError(isLatest: () => boolean) {
    this.popup.message('候補を取得できませんでした');
    this.reposition();
    setTimeout(() => { if (isLatest()) this.close(); }, ERROR_MESSAGE_MS);
  }

  private request(): CompletionRequest {
    const buffer = this.host.buffer;
    return {
      lines: buffer.lines,
      states: buffer.doc.states,
      cursor: buffer.cursor,
      schema: this.host.schema,
      implicitTable: this.host.implicitTable(),
    };
  }
}

/** 挿入位置 start から textBeforeMarker を書いた直後の位置(= $0 の位置) */
function positionOfMarker(start: Pos, textBeforeMarker: string): Pos {
  const markerLines = textBeforeMarker.split('\n');
  const isMultiLine = markerLines.length > 1;
  return {
    line: start.line + markerLines.length - 1,
    column: (isMultiLine ? 0 : start.column) + markerLines[markerLines.length - 1].length,
  };
}
