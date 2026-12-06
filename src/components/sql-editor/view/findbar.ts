// 検索・置換バー(DOM)。入力欄とボタンだけで、検索そのものは持たない(FindController が使う)。
import type { FindOptions } from '../core/search';
import { el } from './dom';

export interface FindBarHandlers {
  /** 検索語・オプションが変わった */
  onQuery(): void;
  /** 次(1)/前(-1)の一致へ */
  onStep(direction: 1 | -1): void;
  onReplace(): void;
  onReplaceAll(): void;
  onClose(): void;
  /** バー内で Ctrl+F / Ctrl+H が押された */
  onOpen(replaceRow: boolean): void;
}

const HTML = `
<div class="sqe-row">
  <button class="sqe-toggle" title="置換を表示 (Ctrl+H)">▸</button>
  <input class="sqe-q" placeholder="検索" spellcheck="false">
  <button class="sqe-opt" data-o="caseSensitive" title="大文字と小文字を区別">Aa</button>
  <button class="sqe-opt" data-o="wholeWord" title="単語単位">ab</button>
  <button class="sqe-opt" data-o="regex" title="正規表現">.*</button>
  <span class="sqe-count"></span>
  <button class="sqe-prev" title="前へ (Shift+Enter / Shift+F3)">↑</button>
  <button class="sqe-next" title="次へ (Enter / F3)">↓</button>
  <button class="sqe-close" title="閉じる (Esc)">×</button>
</div>
<div class="sqe-row sqe-replace-row" hidden>
  <input class="sqe-r" placeholder="置換 (正規表現では $1 や $&amp; が使えます)" spellcheck="false">
  <button class="sqe-rep" title="置換して次へ (Enter)">置換</button>
  <button class="sqe-repall" title="すべて置換 (Ctrl+Enter)">すべて置換</button>
</div>`;

export class FindBar {
  readonly el = el('div', 'sqe-find');
  readonly options: FindOptions = { caseSensitive: false, wholeWord: false, regex: false };

  private queryInput: HTMLInputElement;
  private replaceInput: HTMLInputElement;
  private replaceRow: HTMLElement;
  private toggleButton: HTMLElement;
  private countLabel: HTMLElement;

  constructor(host: HTMLElement, private handlers: FindBarHandlers) {
    const root = this.el;
    root.hidden = true;
    root.innerHTML = HTML;

    const select = <T extends HTMLElement>(selector: string) => root.querySelector(selector) as T;
    this.queryInput = select('.sqe-q');
    this.replaceInput = select('.sqe-r');
    this.replaceRow = select('.sqe-replace-row');
    this.toggleButton = select('.sqe-toggle');
    this.countLabel = select('.sqe-count');

    // 入力欄
    this.queryInput.addEventListener('input', () => handlers.onQuery());
    this.queryInput.addEventListener('keydown', event => this.onKey(event, false));
    this.replaceInput.addEventListener('keydown', event => this.onKey(event, true));

    // オプション(Aa / ab / .*)のオン・オフ
    root.querySelectorAll<HTMLElement>('.sqe-opt').forEach(button => {
      button.onclick = () => {
        const optionName = button.dataset.o as keyof FindOptions;
        this.options[optionName] = !this.options[optionName];
        button.classList.toggle('sqe-on', this.options[optionName]);
        handlers.onQuery();
      };
    });

    // ボタン
    this.toggleButton.onclick = () => this.showReplace(!!this.replaceRow.hidden);
    select('.sqe-next').onclick = () => handlers.onStep(1);
    select('.sqe-prev').onclick = () => handlers.onStep(-1);
    select('.sqe-close').onclick = () => handlers.onClose();
    select('.sqe-rep').onclick = () => handlers.onReplace();
    select('.sqe-repall').onclick = () => handlers.onReplaceAll();

    host.appendChild(root);
  }

  get isOpen() { return !this.el.hidden; }
  get query() { return this.queryInput.value; }
  set query(value: string) { this.queryInput.value = value; }
  get replacement() { return this.replaceInput.value; }

  /** バーを表示する。replaceRow = true なら置換欄も出す(false のときは今の状態のまま) */
  show(replaceRow: boolean) {
    this.el.hidden = false;
    if (replaceRow) this.showReplace(true);
  }

  hide() { this.el.hidden = true; }

  focusQuery() {
    this.queryInput.focus();
    this.queryInput.select();
  }

  setLabel(text: string) {
    if (this.countLabel.textContent !== text) this.countLabel.textContent = text;
  }

  /** 正規表現が不正なときに入力欄を赤くする */
  setInvalid(invalid: boolean) { this.queryInput.classList.toggle('sqe-bad', invalid); }

  remove() { this.el.remove(); }

  private showReplace(visible: boolean) {
    this.replaceRow.hidden = !visible;
    this.toggleButton.textContent = visible ? '▾' : '▸';
  }

  /** 入力欄でのキー操作。inReplace は置換欄にいるとき */
  private onKey(event: KeyboardEvent, inReplace: boolean) {
    if (event.isComposing || event.keyCode === 229) return; // IME の確定中は何もしない

    const handlers = this.handlers;
    const withModifier = event.ctrlKey || event.metaKey;
    const direction = event.shiftKey ? -1 : 1;

    if (event.key === 'Escape') {
      event.preventDefault();
      handlers.onClose();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!inReplace) handlers.onStep(direction);
      else if (withModifier) handlers.onReplaceAll();
      else handlers.onReplace();
    } else if (event.key === 'F3') {
      event.preventDefault();
      handlers.onStep(direction);
    } else if (withModifier && (event.key === 'f' || event.key === 'h')) {
      event.preventDefault();
      handlers.onOpen(event.key === 'h');
    }
  }
}
