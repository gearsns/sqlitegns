// 検索・置換の制御。検索エンジンは core/search.ts、バーの見た目は view/findbar.ts が担当する。
import type { TextBuffer } from '../core/buffer';
import { compileQuery, findNext, matchIndex, replaceAllLines, replacementAt, scanMatches, type Match } from '../core/search';
import { FindBar } from '../view/findbar';

export interface FindHost {
  readonly buffer: TextBuffer;
  closeCompletion(): void;
  /** その行が画面外なら中央へスクロールする */
  centerLine(line: number): void;
  afterEdit(): void;
  redraw(): void;
  focusEditor(): void;
}

/** 編集のあと、件数を数え直すまでの待ち時間(ms) */
const RESCAN_DELAY_MS = 100;
/** 「N 件を置換しました」などの一時メッセージを出しておく時間(ms) */
const NOTE_MS = 2500;
/** 選択中の文字列を検索語にするときの長さの上限 */
const MAX_PREFILL_LENGTH = 200;

export class FindController {
  readonly bar: FindBar;
  private regex: RegExp | null = null;
  private matches: Match[] = [];
  /** 一致が多すぎて数えるのを途中で打ち切った */
  private capped = false;
  /** 文書が編集されて matches が古くなっている */
  private dirty = false;
  /** 一時メッセージとその表示期限 */
  private note = '';
  private noteUntil = 0;
  private rescanTimer = 0;

  constructor(private host: FindHost, container: HTMLElement) {
    this.bar = new FindBar(container, {
      onQuery: () => this.refind(),
      onStep: direction => this.next(direction),
      onReplace: () => this.replaceOne(),
      onReplaceAll: () => this.replaceAll(),
      onClose: () => this.close(),
      onOpen: showReplace => this.open(showReplace),
    });
  }

  get isOpen() { return this.bar.isOpen; }

  /** 描画用のハイライト正規表現(バーが閉じていれば null) */
  get highlight(): RegExp | null { return this.isOpen ? this.regex : null; }

  open(replaceRow: boolean) {
    this.host.closeCompletion();
    this.bar.show(replaceRow);

    // 1行の短い選択があれば、それを検索語にする
    const selected = this.host.buffer.selectedText();
    if (selected && !selected.includes('\n') && selected.length < MAX_PREFILL_LENGTH) {
      this.bar.query = selected;
    }
    this.refind(false);
    this.bar.focusQuery();
  }

  close() {
    this.bar.hide();
    this.regex = null;
    clearTimeout(this.rescanTimer);
    this.host.redraw();
    this.host.focusEditor();
  }

  /** 検索語・オプションから検索し直す。jump = true なら最初の一致を選択する */
  refind(jump = true) {
    const { regex, invalid } = compileQuery(this.bar.query, this.bar.options);
    this.regex = regex;
    this.bar.setInvalid(invalid);
    this.scan();
    this.updateLabel();

    if (jump && regex) this.next(1, true);
    else this.host.redraw();
  }

  /** 文書が編集された。少し待ってから件数を数え直す */
  markDirty() {
    if (!this.isOpen) return;
    this.dirty = true;
    clearTimeout(this.rescanTimer);
    this.rescanTimer = window.setTimeout(() => {
      this.scan();
      this.updateLabel();
      this.host.redraw();
    }, RESCAN_DELAY_MS);
  }

  /** 次(1)/前(-1)の一致を選択する。端では折り返す。inclusive は入力中の絞り込み用 */
  next(direction: 1 | -1, inclusive = false): boolean {
    if (!this.regex) {
      this.open(false);
      return false;
    }

    const buffer = this.host.buffer;
    const match = findNext(buffer.lines, this.regex, buffer.selection(), direction, inclusive);
    if (!match) {
      this.updateLabel();
      return false;
    }

    const [line, startColumn, endColumn] = match;
    buffer.anchor = { line, column: startColumn };
    buffer.cursor = { line, column: endColumn };
    this.host.centerLine(line);
    this.host.afterEdit();
    this.updateLabel();
    return true;
  }

  /** 選択が一致なら置換して次へ。一致でなければ次の一致を選ぶだけ */
  replaceOne() {
    if (!this.regex) return;

    const buffer = this.host.buffer;
    const [selStart, selEnd] = buffer.selection();
    const replaced = replacementAt(buffer.lines, this.regex, selStart, selEnd, this.bar.replacement, this.bar.options.regex);
    if (replaced !== null) buffer.replace(selStart, selEnd, replaced);
    this.next(1);
  }

  /** すべて置換する(Undo は1回分) */
  replaceAll() {
    if (!this.regex) return;

    const buffer = this.host.buffer;
    const result = replaceAllLines(buffer.lines, this.regex, this.bar.replacement, this.bar.options.regex);
    if (!result) {
      this.say('置換する対象がありません');
      return;
    }

    const lastLineLength = buffer.lines[result.endLine].length; // 置換前に取っておく(置換で行配列が変わる)
    buffer.replace(
      { line: result.startLine, column: 0 },
      { line: result.endLine, column: lastLineLength },
      result.text,
    );
    buffer.cursor = buffer.anchor = { line: result.startLine, column: 0 };
    this.say(`${result.count} 件を置換しました`);
    this.host.afterEdit();
  }

  /** 「3 / 12」のような件数表示を更新する */
  updateLabel() {
    this.bar.setLabel(this.labelText());
  }

  dispose() {
    clearTimeout(this.rescanTimer);
    this.bar.remove();
  }

  private labelText(): string {
    if (Date.now() < this.noteUntil) return this.note;
    if (!this.regex) return '';
    if (this.dirty) return '…'; // 数え直し待ち
    if (!this.matches.length) return '結果なし';

    const buffer = this.host.buffer;
    const current = matchIndex(this.matches, buffer.anchor, buffer.cursor) || '?'; // 選択が一致の上にないとき
    return `${current} / ${this.matches.length}${this.capped ? '+' : ''}`;
  }

  /** 検索語に合う一致をすべて数え直す */
  private scan() {
    this.dirty = false;
    if (!this.regex) {
      this.matches = [];
      this.capped = false;
      return;
    }
    ({ matches: this.matches, capped: this.capped } = scanMatches(this.host.buffer.lines, this.regex));
  }

  /** 件数表示の場所に、少しの間メッセージを出す */
  private say(text: string) {
    this.note = text;
    this.noteUntil = Date.now() + NOTE_MS;
    this.updateLabel();
  }
}
