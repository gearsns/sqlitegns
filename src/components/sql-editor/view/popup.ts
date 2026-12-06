// 補完ポップアップ(DOM)。候補の表示・選択移動・位置合わせだけを担当する。
import type { CompletionItem } from '../core/types';
import { el } from './dom';
import { ICON } from './theme';

/** 候補を出す文字の画面上の位置(ホスト要素内のピクセル) */
export interface Anchor {
  x: number;
  /** その行の下端 / 上端 */
  below: number;
  above: number;
}

export class CompletionPopup {
  readonly el = el('div', 'sqe-pop');
  private items: CompletionItem[] = [];
  private selectedIndex = 0;

  constructor(host: HTMLElement, private onPick: (item: CompletionItem) => void) {
    host.appendChild(this.el);
  }

  /** 選べる候補があるか(メッセージ表示中は false) */
  get hasItems() { return this.items.length > 0; }
  get visible() { return this.el.style.display === 'block'; }
  current(): CompletionItem | undefined { return this.items[this.selectedIndex]; }

  show(items: CompletionItem[]) {
    this.items = items;
    this.selectedIndex = 0;
    this.render();
  }

  /** 選択を delta だけ動かす(端で折り返す) */
  move(delta: number) {
    this.selectedIndex = (this.selectedIndex + delta + this.items.length) % this.items.length;
    this.render();
  }

  /** 「読み込み中…」などのメッセージだけを表示する */
  message(text: string) {
    this.items = [];
    this.el.textContent = '';
    this.el.appendChild(el('div', 'sqe-item', text));
    this.el.style.display = 'block';
  }

  hide() {
    this.items = [];
    this.el.style.display = 'none';
  }

  remove() { this.el.remove(); }

  /**
   * 位置合わせ。anchor は候補を出す文字の位置(below = 行の下端、above = 行の上端)。
   * 下に収まらなければ上に出す。左右は host の内側に収める(左端は minX まで)。
   */
  place(anchor: Anchor, hostSize: { w: number; h: number }, minX: number) {
    const popupHeight = this.el.offsetHeight;
    const fitsBelow = anchor.below + popupHeight <= hostSize.h;
    const top = fitsBelow ? anchor.below : anchor.above - popupHeight;

    const rightLimit = hostSize.w - this.el.offsetWidth - 4;
    const left = Math.max(minX, Math.min(anchor.x, rightLimit));

    this.el.style.left = left + 'px';
    this.el.style.top = top + 'px';
  }

  private render() {
    this.el.textContent = '';
    this.items.forEach((item, index) => {
      const isSelected = index === this.selectedIndex;
      const row = el('div', 'sqe-item' + (isSelected ? ' sqe-on' : ''));
      row.append(
        el('i', 'sqe-kind sqe-' + item.kind, ICON[item.kind]),
        el('span', '', item.label),
        el('em', '', item.detail || ''),
      );
      row.onmousedown = event => {
        event.preventDefault(); // エディタからフォーカスを奪わない
        this.onPick(item);
      };
      this.el.appendChild(row);
    });
    this.el.style.display = 'block';

    const selectedRow = this.el.children[this.selectedIndex] as HTMLElement | undefined;
    selectedRow?.scrollIntoView?.({ block: 'nearest' });
  }
}
