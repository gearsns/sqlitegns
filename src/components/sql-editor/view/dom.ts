// DOM の小さな補助。

/** クラス名とテキストつきで要素を作る */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text) element.textContent = text;
  return element;
}

/** 登録したリスナー・タイマーなどを destroy() でまとめて解除するための入れ物 */
export class Disposables {
  private disposers: (() => void)[] = [];

  /** 解除時に呼ぶ処理を積む */
  add(dispose: () => void) {
    this.disposers.push(dispose);
  }

  /** イベントリスナーを登録して、解除処理も積む */
  on<K extends keyof HTMLElementEventMap>(
    target: HTMLElement, type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions,
  ): void;
  on<K extends keyof WindowEventMap>(
    target: Window, type: K, handler: (event: WindowEventMap[K]) => void, options?: AddEventListenerOptions,
  ): void;
  on(target: EventTarget, type: string, handler: (event: any) => void, options?: AddEventListenerOptions) {
    target.addEventListener(type, handler, options);
    this.disposers.push(() => target.removeEventListener(type, handler, options));
  }

  /** 一定間隔で処理を繰り返し、解除処理も積む */
  interval(callback: () => void, ms: number) {
    const timerId = window.setInterval(callback, ms);
    this.disposers.push(() => clearInterval(timerId));
  }

  dispose() {
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
  }
}
