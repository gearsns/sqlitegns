// SQL エディタ本体。各部品(バッファ・補完・検索・描画)を組み合わせ、入力イベントを受け持つ。
// フレームワークには依存しない。host 要素を渡して new し、不要になったら destroy() する。
import './editor.css';
import { TextBuffer } from '../core/buffer';
import { SchemaCache } from '../core/schema';
import { isSamePos, positionAfter } from '../core/pos';
import { matchSpecialInput, toggleCase } from '../core/specialInput';
import type { Pos } from '../core/types';
import { fullToHalfAscii, identifierRangeAt, wordEndAfter, wordRangeAt, wordStartBefore } from '../core/words';
import { Disposables, el } from '../view/dom';
import { Metrics } from '../view/metrics';
import { GUTTER, LINE_HEIGHT, Renderer } from '../view/renderer';
import { FAMILY, PAL, resolveTheme, type Palette, type ThemeName } from '../view/theme';
import { CompletionController } from './CompletionController';
import { FindController } from './FindController';
import { DEFAULT_OPTIONS, type CursorInfo, type SqlEditorOptions } from './options';

// --- タイミング(ms) ---
const CARET_BLINK_MS = 530;
const AUTOSCROLL_INTERVAL_MS = 30;
/** 編集のあと、最長行の幅を測り直すまでの待ち時間(最長行を短くした場合に備える) */
const WIDTH_RECALC_DELAY_MS = 300;
/** 入力が止まってから onChange を呼ぶまでの待ち時間 */
const CHANGE_DELAY_MS = 150;
/** 遠くへの横スクロール(Home/End など)にかけるアニメーション時間 */
const HSCROLL_ANIMATION_MS = 120;
/** Esc の直後に外へフォーカスが奪われたら、取り戻す猶予 */
const ESCAPE_REFOCUS_MS = 400;

// --- 表示まわり ---
/** カーソルを端から離しておく余白(半角の文字数) */
const CURSOR_MARGIN_CHARS = 3;
/** 行末に残す余白(半角の文字数)。カーソルの余白 + 1 */
const END_PADDING_CHARS = CURSOR_MARGIN_CHARS + 1;
/** 最終行の下に残す余白(px) */
const BOTTOM_PADDING = 60;
/** この文字数ぶんより近い横移動は、アニメーションせず即時にスクロールする */
const INSTANT_HSCROLL_CHARS = 6;
/** ドラッグ選択中の自動スクロールの最大速度(px / 回) */
const MAX_AUTOSCROLL_SPEED = 40;
/** 見えない入力欄の幅(px)。変換中でなければこれで足りる */
const IDLE_INPUT_WIDTH = 120;

/** Mac では VS Code と同じく、単語移動が Option、行頭/行末・文書の先頭/末尾が Cmd になる */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** 修飾キーの状態 */
interface Mods { ctrl: boolean; meta: boolean; alt: boolean; shift: boolean }

type Settings = Required<Pick<SqlEditorOptions, 'showWhitespace' | 'tabSize' | 'indent' | 'fullToHalf' | 'theme'>>
  & Pick<SqlEditorOptions, 'onChange' | 'onCursorChange'>;

export class SqlEditor {
  /** 文書・カーソル・履歴(高度な操作用。通常は下の公開メソッドを使う) */
  readonly buffer = new TextBuffer();
  readonly schema: SchemaCache;

  private settings: Settings;
  /**
   * 文には書かれていないが、常に補完の対象にするテーブル名(Edit 画面で入力したテーブル)。
   * 検索 SQL が「select * from <テーブル> <エディタの内容>」として実行されるので、カラムは修飾なしで補完する。
   */
  private implicitTable: string | undefined;

  // --- DOM ---
  private scroller = el('div', 'sqe-scroll');
  /** スクロール量を作るための、大きさだけの要素 */
  private space = el('div', 'sqe-space');
  private canvas = el('canvas');
  /** 見えない入力欄。キー入力・IME・クリップボードを受ける */
  private input = el('textarea', 'sqe-input');
  private ctx: CanvasRenderingContext2D;
  private metrics: Metrics;
  private renderer: Renderer;
  private completion: CompletionController;
  private find: FindController;
  private disposables = new Disposables();

  // --- 表示の状態 ---
  private palette: Palette = PAL.light;
  private themeName: ThemeName = 'light';
  /** 最長行の幅(横スクロールの幅になる) */
  private contentWidth = 0;
  private caretOn = true;
  private focused = false;

  // --- マウス ---
  private dragging = false;
  private lastMouse: MouseEvent | null = null;

  // --- 入力 ---
  /** IME で変換中の未確定文字列 */
  private composition = '';
  private composing = false;
  /** 最後に Esc を押した時刻(フォーカス奪取の検出用) */
  private lastEscapeAt = 0;
  /**
   * ↑↓ で行をまたぐとき保つ横位置(px)。短い行を通っても、元の位置に戻れる。
   * at = この横位置で最後に動いたあとのカーソル。それ以外の方法で動いたら(at と違えば)使わない。
   */
  private goal: { x: number; at: Pos } | null = null;

  // --- 後始末が必要なもの ---
  private disposed = false;
  private lastCursorKey = '';
  private frameId = 0;
  private scrollAnimationId = 0;
  private widthTimer = 0;
  private changeTimer = 0;

  constructor(private readonly host: HTMLElement, options: SqlEditorOptions = {}) {
    this.settings = { ...DEFAULT_OPTIONS, ...definedOnly(options) };
    this.implicitTable = options.implicitTable?.trim() || undefined;
    host.classList.add('sqe');
    this.setupDom();

    this.ctx = this.canvas.getContext('2d')!;
    this.metrics = new Metrics(this.ctx);
    this.metrics.tabSize = this.settings.tabSize;
    this.renderer = new Renderer(this.canvas, this.ctx, this.metrics);
    this.schema = new SchemaCache(options.provider, () => this.draw()); // 取得が済むたびに色分けを更新

    this.completion = new CompletionController({
      buffer: this.buffer,
      schema: this.schema,
      isComposing: () => this.composing,
      implicitTable: () => this.implicitTable,
      anchorOf: position => ({
        x: GUTTER - this.scroller.scrollLeft + this.metrics.width(this.buffer.lines[position.line].slice(0, position.column)),
        below: (position.line + 1) * LINE_HEIGHT - this.scroller.scrollTop,
        above: position.line * LINE_HEIGHT - this.scroller.scrollTop,
      }),
      hostSize: () => ({ w: host.clientWidth, h: host.clientHeight }),
      afterEdit: () => this.afterEdit(),
    }, host);

    this.find = new FindController({
      buffer: this.buffer,
      closeCompletion: () => this.completion.close(),
      centerLine: line => this.centerLine(line),
      afterEdit: () => this.afterEdit(),
      redraw: () => this.draw(),
      focusEditor: () => this.focus(),
    }, host);

    this.buffer.onEdit = event => this.onBufferEdit(event.inserted);
    this.buffer.onReset = () => this.onBufferReset();
    this.bindEvents();
    this.applyTheme();
    this.buffer.setText(options.value ?? '');
    this.schema.loadTables().catch(() => {});
    this.preloadImplicitTable();
  }

  // ======================= 公開 API =======================

  getValue(): string {
    return this.buffer.getText();
  }

  /** 内容を置き換える(履歴はリセットされ、onChange は呼ばれない) */
  setValue(text: string) {
    this.completion.close();
    this.buffer.setText(text);
  }

  focus() {
    this.input.focus({ preventScroll: true });
  }

  undo() {
    if (!this.buffer.undo()) return;
    this.completion.close();
    this.afterEdit();
  }

  redo() {
    if (!this.buffer.redo()) return;
    this.completion.close();
    this.afterEdit();
  }

  openFind(replace = false) {
    this.find.open(replace);
  }

  /** カーソル位置(選択があればその範囲)にテキストを挿入して、エディタにフォーカスを戻す。テーブル名・カラム名の貼り付けなどに使う */
  insertText(text: string) {
    if (!text) return;
    this.completion.close();
    this.buffer.insert(text);
    this.afterEdit();
    this.focus();
  }

  getCursor(): Pos {
    return { ...this.buffer.cursor };
  }

  /** カーソルを動かす(anchor を渡すと選択範囲になる)。範囲外は文書内に収める */
  setCursor(cursor: Pos, anchor: Pos = cursor) {
    this.buffer.cursor = this.clamp(cursor);
    this.buffer.anchor = this.clamp(anchor);
    this.completion.close();
    this.afterEdit();
  }

  /** 実行中にオプションを変える(指定したものだけ反映)。フレームワークのプロパティ更新から呼ぶ想定 */
  setOptions(changes: Partial<SqlEditorOptions>) {
    const defined = definedOnly(changes);
    const settings = this.settings;

    if ('provider' in changes) {
      this.schema.setProvider(changes.provider); // undefined を渡すと取得元を外す
      this.preloadImplicitTable(); // キャッシュが捨てられたので、カラムを取り直す
    }
    if ('implicitTable' in changes) {
      this.implicitTable = changes.implicitTable?.trim() || undefined; // undefined / 空文字で解除
      this.preloadImplicitTable();
    }

    if (defined.showWhitespace !== undefined) settings.showWhitespace = defined.showWhitespace;
    if (defined.fullToHalf !== undefined) settings.fullToHalf = defined.fullToHalf;
    if (defined.indent !== undefined) settings.indent = defined.indent;
    if (defined.onChange !== undefined) settings.onChange = defined.onChange;
    if (defined.onCursorChange !== undefined) settings.onCursorChange = defined.onCursorChange;

    if (defined.tabSize !== undefined && defined.tabSize !== this.metrics.tabSize) {
      settings.tabSize = this.metrics.tabSize = defined.tabSize;
      this.recalcWidth(); // タブ幅が変わると行の幅も変わる
    }
    if (defined.theme !== undefined) {
      settings.theme = defined.theme;
      this.applyTheme();
    }
    this.draw();
  }

  /** 後始末。リスナー・タイマー・追加した DOM をすべて解除する(2回呼んでも安全) */
  destroy() {
    if (this.disposed) return;
    this.disposed = true;

    this.disposables.dispose();
    cancelAnimationFrame(this.frameId);
    cancelAnimationFrame(this.scrollAnimationId);
    clearTimeout(this.widthTimer);
    clearTimeout(this.changeTimer);

    this.completion.dispose();
    this.find.dispose();
    this.scroller.remove();
    this.input.remove();
    this.host.classList.remove('sqe');
    delete this.host.dataset.theme;
  }

  /**
   * implicitTable のカラムを先に取得しておく。補完の応答が速くなるのと、
   * まだ補完を出していなくても、そのテーブルのカラム名が色分けされるようにするため。
   * (テーブル名が途中までの入力で見つからないときは何もしない)
   */
  private preloadImplicitTable() {
    const name = this.implicitTable;
    if (!name) return;
    this.schema.loadTables()
      .then(() => {
        const table = this.schema.find(name);
        return table && this.schema.loadColumns(table);
      })
      .catch(() => {});
  }

  // ======================= 初期化 =======================

  private setupDom() {
    const input = this.input;
    input.lang = 'ja';
    input.style.fontFamily = FAMILY; // 描画と同じフォントにして、入力欄内の文字幅をキャンバスの表示と揃える
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocomplete', 'off');

    this.space.appendChild(this.canvas);
    this.scroller.appendChild(this.space);
    this.host.append(this.scroller, input);
  }

  private bindEvents() {
    this.bindMouseEvents();
    this.bindInputEvents();
    this.bindEnvironmentEvents();
  }

  /** スクロール・マウス */
  private bindMouseEvents() {
    const { disposables, scroller, canvas } = this;

    disposables.on(scroller, 'scroll', () => {
      if (this.dragging && this.lastMouse) this.buffer.cursor = this.hit(this.lastMouse);
      this.draw();
    });
    // ホイールはJS側で処理し、スクロールと再描画を同じフレームで行う(ブラウザ任せだと描画が1フレーム遅れて揺れる)
    disposables.on(scroller, 'wheel', event => this.onWheel(event), { passive: false });

    // 外からのドラッグ&ドロップ(テーブル名・カラム名など)。ドロップ位置にカーソルを置いて挿入する
    const acceptsDrop = (event: DragEvent) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('text/plain');
    const onDragOver = (event: DragEvent) => {
      if (!acceptsDrop(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      this.buffer.cursor = this.buffer.anchor = this.hit(event); // 落とす位置をキャレットで見せる
      this.focus();
      this.caretOn = true;
      this.draw();
    };
    disposables.on(scroller, 'dragenter', onDragOver);
    disposables.on(scroller, 'dragover', onDragOver);
    disposables.on(scroller, 'drop', event => {
      const text = event.dataTransfer?.getData('text/plain');
      if (!text) return;
      event.preventDefault();
      this.buffer.cursor = this.buffer.anchor = this.hit(event);
      this.insertText(text.replace(/\r\n?/g, '\n'));
    });

    disposables.on(canvas, 'mousedown', event => this.onMouseDown(event));
    disposables.on(canvas, 'dblclick', event => this.selectWordAt(event));
    disposables.on(window, 'mousemove', event => {
      if (!this.dragging) return;
      this.lastMouse = event;
      this.buffer.cursor = this.hit(event);
      this.draw();
    });
    disposables.on(window, 'mouseup', () => { this.dragging = false; });
  }

  /** キー・IME・クリップボード(すべて見えない入力欄が受ける) */
  private bindInputEvents() {
    const { disposables, input, buffer } = this;

    disposables.on(input, 'keydown', event => this.onKeyDown(event));
    disposables.on(input, 'input', event => {
      if (!(event as InputEvent).isComposing) this.commitInput();
    });

    // IME: 変換中の文字は this.composition に持ち、確定したら commitInput で文書へ入れる
    disposables.on(input, 'compositionstart', () => {
      if (buffer.hasSelection()) buffer.insert(''); // 選択範囲は変換の開始で消える
      this.composition = '';
      this.composing = true;
      this.completion.close();
    });
    disposables.on(input, 'compositionupdate', event => {
      this.composition = event.data;
      this.caretOn = true;
      this.reveal();
      this.draw();
    });
    disposables.on(input, 'compositionend', () => {
      this.composition = '';
      this.composing = false;
      this.commitInput();
    });

    disposables.on(input, 'focus', () => {
      this.focused = true;
      this.draw();
    });
    disposables.on(input, 'blur', () => this.onBlur());

    // クリップボード
    disposables.on(input, 'copy', event => {
      event.preventDefault();
      event.clipboardData!.setData('text/plain', buffer.selectedText());
    });
    disposables.on(input, 'cut', event => {
      event.preventDefault();
      event.clipboardData!.setData('text/plain', buffer.selectedText());
      buffer.insert('');
      this.afterEdit();
    });
    disposables.on(input, 'paste', event => {
      event.preventDefault();
      buffer.insert(event.clipboardData!.getData('text/plain').replace(/\r\n?/g, '\n'));
      this.completion.close();
      this.afterEdit();
    });
  }

  /** サイズ変更・テーマ・カーソルの点滅・ドラッグ中の自動スクロール */
  private bindEnvironmentEvents() {
    const disposables = this.disposables;

    const resizeObserver = new ResizeObserver(() => {
      this.size();
      this.draw();
    });
    resizeObserver.observe(this.host);
    disposables.add(() => resizeObserver.disconnect());

    const darkModeQuery = matchMedia('(prefers-color-scheme: dark)');
    const onThemeChange = () => this.applyTheme();
    darkModeQuery.addEventListener('change', onThemeChange);
    disposables.add(() => darkModeQuery.removeEventListener('change', onThemeChange));

    disposables.interval(() => {
      this.caretOn = !this.caretOn;
      this.applyTheme(); // 埋め込み先が <html data-theme> を切り替えても追従できるよう、点滅のついでに確認する
      this.draw();
    }, CARET_BLINK_MS);
    disposables.interval(() => this.autoScroll(), AUTOSCROLL_INTERVAL_MS);
  }

  // ======================= 文書の変更への反応 =======================

  /** 編集があった: 幅を更新し、検索・変更通知を予約する */
  private onBufferEdit(insertedLines: string[]) {
    // 長くなった分はすぐ反映する
    for (const line of insertedLines) {
      const width = this.metrics.estimate(line);
      if (width > this.contentWidth) this.contentWidth = width;
    }
    // 短くなった分は、少し待ってから測り直す
    clearTimeout(this.widthTimer);
    this.widthTimer = window.setTimeout(() => {
      this.recalcWidth();
      this.draw();
    }, WIDTH_RECALC_DELAY_MS);
    this.size();

    this.find.markDirty();

    clearTimeout(this.changeTimer);
    this.changeTimer = window.setTimeout(() => this.settings.onChange?.(this.getValue()), CHANGE_DELAY_MS);
  }

  /** 文書全体が入れ替わった(setValue) */
  private onBufferReset() {
    this.recalcWidth();
    this.find.markDirty();
    this.scroller.scrollTop = 0;
    this.scroller.scrollLeft = 0;
    this.draw();
  }

  // ======================= レイアウト・スクロール =======================

  private recalcWidth() {
    this.contentWidth = this.metrics.maxWidth(this.buffer.lines);
    this.size();
  }

  /** スクロール量を作る要素の大きさを合わせる */
  private size() {
    const { clientWidth, clientHeight } = this.scroller;
    const contentWidth = GUTTER + this.contentWidth + this.metrics.charWidth * END_PADDING_CHARS;
    const contentHeight = this.buffer.lines.length * LINE_HEIGHT + BOTTOM_PADDING;
    this.space.style.width = Math.max(clientWidth, contentWidth) + 'px';
    this.space.style.height = Math.max(clientHeight, contentHeight) + 'px';
  }

  /** 横スクロール。近い移動は即時、Home/End のような大きな移動はイージングで動かす */
  private hscroll(targetLeft: number) {
    cancelAnimationFrame(this.scrollAnimationId);
    const scroller = this.scroller;
    const startLeft = scroller.scrollLeft;
    const distance = targetLeft - startLeft;

    if (Math.abs(distance) < this.metrics.charWidth * INSTANT_HSCROLL_CHARS) {
      scroller.scrollLeft = targetLeft;
      return;
    }

    const startTime = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - startTime) / HSCROLL_ANIMATION_MS);
      const eased = 1 - (1 - progress) ** 3; // だんだん減速する
      scroller.scrollLeft = startLeft + distance * eased;
      if (progress < 1) this.scrollAnimationId = requestAnimationFrame(step);
    };
    this.scrollAnimationId = requestAnimationFrame(step);
  }

  /** カーソルが見える位置までスクロールする(端から3文字ぶんの余白を保つ) */
  private reveal() {
    const scroller = this.scroller;
    const cursor = this.buffer.cursor;

    // 縦
    const viewHeight = scroller.clientHeight;
    const cursorTop = cursor.line * LINE_HEIGHT;
    if (cursorTop < scroller.scrollTop) {
      scroller.scrollTop = cursorTop;
    } else if (cursorTop + LINE_HEIGHT > scroller.scrollTop + viewHeight) {
      scroller.scrollTop = cursorTop + LINE_HEIGHT - viewHeight;
    }

    // 横
    const visibleWidth = scroller.clientWidth - GUTTER;
    const margin = this.metrics.charWidth * CURSOR_MARGIN_CHARS;
    const cursorX = this.metrics.width(this.buffer.lines[cursor.line].slice(0, cursor.column) + this.composition);
    if (cursorX > this.contentWidth) {
      this.contentWidth = cursorX; // カーソルのある位置までは必ずスクロールできるようにする
      this.size();
    }
    if (cursorX < scroller.scrollLeft + margin) {
      this.hscroll(Math.max(0, cursorX - margin));
    } else if (cursorX > scroller.scrollLeft + visibleWidth - margin) {
      this.hscroll(cursorX - visibleWidth + margin);
    }
  }

  /** その行が画面外なら中央へスクロールする(検索で遠くの行に飛ぶとき) */
  private centerLine(line: number) {
    const scroller = this.scroller;
    const lineTop = line * LINE_HEIGHT;
    const viewHeight = scroller.clientHeight;
    const isOffScreen = lineTop < scroller.scrollTop || lineTop + LINE_HEIGHT > scroller.scrollTop + viewHeight;
    if (isOffScreen) scroller.scrollTop = Math.max(0, lineTop - viewHeight / 2 + LINE_HEIGHT / 2);
  }

  /** ドラッグ選択中にエディタの外へ出たら、その方向へ自動スクロールする */
  private autoScroll() {
    const mouse = this.lastMouse;
    if (!this.dragging || !mouse) return;

    const scroller = this.scroller;
    const rect = scroller.getBoundingClientRect();
    const limitSpeed = (value: number) => Math.max(-MAX_AUTOSCROLL_SPEED, Math.min(MAX_AUTOSCROLL_SPEED, value));

    // はみ出した距離が、そのままスクロール速度になる(0 = はみ出していない)
    let overflowY = 0;
    if (mouse.clientY < rect.top) overflowY = mouse.clientY - rect.top;
    else if (mouse.clientY > rect.bottom) overflowY = mouse.clientY - rect.bottom;

    let overflowX = 0;
    if (mouse.clientX < rect.left + GUTTER) overflowX = mouse.clientX - rect.left - GUTTER;
    else if (mouse.clientX > rect.right) overflowX = mouse.clientX - rect.right;

    if (!overflowX && !overflowY) return;
    scroller.scrollTop += limitSpeed(overflowY);
    scroller.scrollLeft += limitSpeed(overflowX);
    this.buffer.cursor = this.hit(mouse);
    this.draw();
  }

  /** 編集・移動のあとの共通処理 */
  private afterEdit() {
    this.caretOn = true;
    this.reveal();
    this.draw();
  }

  // ======================= 描画 =======================

  /** 次のアニメーションフレームで描く(同じフレーム内の呼び出しは1回にまとめる) */
  private draw() {
    if (this.disposed || this.frameId) return;
    this.frameId = requestAnimationFrame(() => {
      this.frameId = 0;
      this.paint();
    });
  }

  private paint() {
    const { scroller, buffer } = this;
    const width = scroller.clientWidth;
    const height = scroller.clientHeight;

    const widest = this.renderer.paint({
      lines: buffer.lines,
      states: buffer.doc.states,
      names: this.schema,
      cursor: buffer.cursor,
      anchor: buffer.anchor,
      composition: this.composition,
      scrollTop: scroller.scrollTop,
      scrollLeft: scroller.scrollLeft,
      width,
      height,
      focused: this.focused,
      caretOn: this.caretOn,
      showWhitespace: this.settings.showWhitespace,
      findRegex: this.find.highlight,
      palette: this.palette,
    });

    if (widest > this.contentWidth + 1) {
      this.contentWidth = widest; // 見積もりが足りなければ実測値で補正
      this.size();
    }
    this.placeInput(width, height);
    this.completion.reposition();
    if (this.find.isOpen) this.find.updateLabel();
    this.emitCursor();
  }

  /**
   * 見えない入力欄をカーソル位置に置く(IME の候補ウィンドウはこの位置を基準に出る)。
   * 変換中の文字列は入力欄の中にあるので、入力欄は変換の開始位置に置き、文字列が収まる幅にする
   * (狭いと入力欄内で横スクロールして位置がずれる)。表示領域の外にはみ出さないよう収める。
   */
  private placeInput(viewWidth: number, viewHeight: number) {
    const scroller = this.scroller;
    const cursor = this.buffer.cursor;
    const textBeforeCursor = this.buffer.lines[cursor.line].slice(0, cursor.column);
    const cursorX = GUTTER - scroller.scrollLeft + this.metrics.width(textBeforeCursor);
    const cursorY = cursor.line * LINE_HEIGHT - scroller.scrollTop;

    const inputWidth = this.composition
      ? this.metrics.width(this.composition) + this.metrics.charWidth * 2
      : IDLE_INPUT_WIDTH;
    this.input.style.width = inputWidth + 'px';
    this.input.style.left = Math.max(0, Math.min(cursorX, viewWidth - inputWidth)) + 'px';
    this.input.style.top = Math.max(0, Math.min(cursorY, viewHeight - LINE_HEIGHT)) + 'px';
  }

  private applyTheme() {
    const name = resolveTheme(this.settings.theme);
    const unchanged = name === this.themeName && this.host.dataset.theme;
    if (unchanged) return;

    this.themeName = name;
    this.palette = PAL[name];
    this.host.dataset.theme = name;
    this.draw();
  }

  /** カーソル位置・行数が変わったときだけ onCursorChange を呼ぶ */
  private emitCursor() {
    const cursor = this.buffer.cursor;
    const lineCount = this.buffer.lines.length;
    const key = `${cursor.line}:${cursor.column}:${lineCount}`;
    if (key === this.lastCursorKey) return;

    this.lastCursorKey = key;
    this.settings.onCursorChange?.({ line: cursor.line + 1, column: cursor.column + 1, lineCount } satisfies CursorInfo);
  }

  // ======================= マウス =======================

  /**
   * 画面上の位置 → 文書内の位置。
   * 通常は、文字の境界のうち近い方を返す(カーソルを置くとき)。
   * floor = true なら、マウスの下にある文字の手前を返す(単語選択のとき)。
   */
  private hit(event: MouseEvent, floor = false): Pos {
    const { scroller } = this;
    const lines = this.buffer.lines;
    const canvasRect = this.canvas.getBoundingClientRect();

    const lineIndex = Math.floor((event.clientY - canvasRect.top + scroller.scrollTop) / LINE_HEIGHT);
    const line = Math.max(0, Math.min(lines.length - 1, lineIndex));
    const text = lines[line];
    const x = event.clientX - canvasRect.left - GUTTER + scroller.scrollLeft;

    return { line, column: this.columnAtX(text, x, floor) };
  }

  /** 行 text の中で、行頭から x px の位置に対応する桁。floor = true なら x の左にある文字境界、そうでなければ近い方の境界 */
  private columnAtX(text: string, x: number, floor = false): number {
    const metrics = this.metrics;

    // x を超えない最大の桁を二分探索で求める
    let low = 0;
    let high = text.length;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (metrics.width(text.slice(0, mid)) <= x) low = mid;
      else high = mid - 1;
    }

    // 次の文字の右半分をクリックしたなら、その右の境界に置く
    if (!floor && low < text.length) {
      const leftEdge = metrics.width(text.slice(0, low));
      const charWidth = metrics.width(text.slice(0, low + 1)) - leftEdge;
      if (x - leftEdge > charWidth / 2) low++;
    }
    return low;
  }

  private onMouseDown(event: MouseEvent) {
    event.preventDefault();
    this.focus();

    const position = this.hit(event);
    this.buffer.cursor = position;
    if (!event.shiftKey) this.buffer.anchor = position; // Shift を押していれば選択を伸ばす

    this.dragging = true;
    this.lastMouse = event;
    this.caretOn = true;
    this.completion.close();
    this.draw();
  }

  /** ダブルクリックで単語を選択する */
  private selectWordAt(event: MouseEvent) {
    const position = this.hit(event, true);
    const [wordStart, wordEnd] = wordRangeAt(this.buffer.lines[position.line], position.column);
    this.buffer.anchor = { line: position.line, column: wordStart };
    this.buffer.cursor = { line: position.line, column: wordEnd };
    this.draw();
  }

  private onWheel(event: WheelEvent) {
    if (event.ctrlKey) return; // ピンチズームはブラウザに任せる
    event.preventDefault();
    cancelAnimationFrame(this.scrollAnimationId);

    const scroller = this.scroller;
    // deltaMode: 0 = ピクセル、1 = 行、2 = ページ
    const unit = event.deltaMode === 1 ? LINE_HEIGHT : event.deltaMode === 2 ? scroller.clientHeight : 1;
    let deltaX = event.deltaX * unit;
    let deltaY = event.deltaY * unit;
    if (event.shiftKey && !deltaX) { // Shift + ホイールは横スクロール
      deltaX = deltaY;
      deltaY = 0;
    }
    scroller.scrollLeft += deltaX;
    scroller.scrollTop += deltaY;
  }

  // ======================= キーボード・入力 =======================

  /** 入力欄に入った確定文字を文書へ反映する(通常の入力と IME の確定) */
  private commitInput() {
    let text = this.input.value;
    this.input.value = '';
    if (!text) return;

    text = text.replace(/\r\n?/g, '\n');
    if (this.settings.fullToHalf) text = fullToHalfAscii(text);
    this.buffer.insert(text, 'typing');
    this.afterEdit();

    const isPlainAscii = /^[\x20-\x7e]*$/.test(text);
    if (isPlainAscii) void this.completion.trigger(false);
    else this.completion.close();
  }

  private onBlur() {
    this.focused = false;
    this.completion.close();
    this.draw();

    // Esc の直後に外へフォーカスが奪われた場合は取り戻す(埋め込み先の画面が Esc を処理することがあるため)
    const justPressedEscape = performance.now() - this.lastEscapeAt < ESCAPE_REFOCUS_MS;
    if (!this.disposed && justPressedEscape) {
      setTimeout(() => {
        window.focus();
        this.focus();
      }, 0);
    }
  }

  private onKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return; // IME 変換中は IME に任せる

    const withModifier = event.ctrlKey || event.metaKey;
    const shift = event.shiftKey;
    // Ctrl/Cmd と文字キーの組み合わせは、Shift の有無に関わらず小文字で扱う
    const key = withModifier && event.key.length === 1 ? event.key.toLowerCase() : event.key;

    this.caretOn = true;
    if (key === 'Escape') this.lastEscapeAt = performance.now();
    // 「s@」+ Tab は、補完の候補が出ていても先に展開する(Tab は補完の確定にも使うため、補完より優先)
    if (key === 'Tab' && !withModifier && !shift && this.expandSpecialInput()) {
      event.preventDefault();
      this.completion.close();
      this.afterEdit();
      return;
    }
    if (this.completion.handleKey(event, key)) {
      this.draw();
      return;
    }
    const mods: Mods = { ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift };
    if (this.runCommand(key, withModifier, mods)) {
      event.preventDefault();
      this.afterEdit();
    }
    // 処理しなかったキー(文字入力など)は preventDefault せず、入力欄の input イベントに任せる
  }

  /** ショートカット・カーソル移動・編集キー。処理したら true */
  private runCommand(key: string, withModifier: boolean, mods: Mods): boolean {
    const { shift } = mods;
    if (key === 'F3') {
      this.find.next(shift ? -1 : 1);
      return true;
    }
    if (this.runModifiedMove(key, mods)) return true;
    if (withModifier) return this.runShortcut(key, shift);
    return this.runPlainKey(key, shift);
  }

  /**
   * 修飾キー付きのカーソル移動・単語削除(Shift が付けば選択を伸ばす)。VS Code の既定のキーに合わせる。
   *   Windows/Linux: Ctrl+←→ = 単語、Ctrl+Home/End = 文書の先頭/末尾、Ctrl+Backspace/Delete = 単語を削除
   *   Mac:           Option+←→ = 単語、Cmd+←→ = 行頭/行末、Cmd+↑↓ = 文書の先頭/末尾、Option+Backspace/Delete = 単語を削除
   */
  private runModifiedMove(key: string, mods: Mods): boolean {
    const { ctrl, meta, alt, shift } = mods;
    const { buffer } = this;
    const { cursor, lines } = buffer;

    const wordModifier = IS_MAC ? alt && !ctrl && !meta : ctrl && !alt && !meta;
    const lineModifier = IS_MAC && meta && !ctrl && !alt; // Mac の Cmd+←→
    const documentModifier = (ctrl || meta) && !alt;

    const lastLine = lines.length - 1;
    const documentStart: Pos = { line: 0, column: 0 };
    const documentEnd: Pos = { line: lastLine, column: lines[lastLine].length };

    switch (key) {
      case 'ArrowLeft':
        if (wordModifier) this.moveCursor(wordLeftOf(cursor, lines), shift);
        else if (lineModifier) this.moveCursor(smartHomeOf(cursor, lines), shift);
        else return false;
        return true;
      case 'ArrowRight':
        if (wordModifier) this.moveCursor(wordRightOf(cursor, lines), shift);
        else if (lineModifier) this.moveCursor({ line: cursor.line, column: lines[cursor.line].length }, shift);
        else return false;
        return true;
      case 'ArrowUp':
      case 'ArrowDown':
        if (!(IS_MAC && meta && !ctrl && !alt)) return false; // Mac の Cmd+↑↓
        this.moveCursor(key === 'ArrowUp' ? documentStart : documentEnd, shift);
        return true;
      case 'Home':
      case 'End':
        if (!documentModifier) return false;
        this.moveCursor(key === 'Home' ? documentStart : documentEnd, shift);
        return true;
      case 'Backspace':
      case 'Delete':
        if (!wordModifier || shift) return false;
        this.deleteWord(key === 'Backspace');
        if (this.completion.hasItems) void this.completion.trigger(false);
        return true;
      default:
        return false;
    }
  }

  /** カーソルを動かす。shift なら選択を伸ばし、そうでなければ選択を解除する */
  private moveCursor(position: Pos, shift: boolean) {
    const buffer = this.buffer;
    buffer.cursor = position;
    if (!shift) buffer.anchor = position;
    this.completion.close();
  }

  /**
   * ↑↓・PageUp/PageDown の移動。VS Code と同じく:
   *  - 選択中に Shift なしで押すと、↑ は選択の先頭、↓ は選択の末尾を起点にする
   *  - 短い行を通っても、元の横位置を覚えている
   *  - 1行目で ↑ を押すと行頭へ、最終行で ↓ を押すと行末へ動く
   */
  private moveVertically(delta: number, shift: boolean) {
    const { buffer, metrics } = this;
    const { lines, cursor } = buffer;
    const [selectionStart, selectionEnd] = buffer.selection();

    const from = !shift && buffer.hasSelection() ? (delta < 0 ? selectionStart : selectionEnd) : cursor;
    const goal = this.goal && isSamePos(this.goal.at, from) ? this.goal.x : null;
    const goalX = goal ?? metrics.width(lines[from.line].slice(0, from.column));

    const targetLine = from.line + delta;
    let target: Pos;
    if (targetLine < 0) target = { line: 0, column: 0 };
    else if (targetLine > lines.length - 1) target = { line: lines.length - 1, column: lines[lines.length - 1].length };
    else target = { line: targetLine, column: this.columnAtX(lines[targetLine], goalX) };

    this.moveCursor(target, shift);
    // 端で行頭/行末へ押し込まれたときは、横位置を更新する
    const atEdge = targetLine < 0 || targetLine > lines.length - 1;
    this.goal = { x: atEdge ? metrics.width(lines[target.line].slice(0, target.column)) : goalX, at: target };
  }

  /** Ctrl+Backspace / Ctrl+Delete: 選択があれば選択を、なければカーソルから単語の境界までを削除する */
  private deleteWord(backward: boolean) {
    const { buffer } = this;
    const { cursor, lines } = buffer;
    if (buffer.hasSelection()) {
      buffer.insert('');
      return;
    }
    const target = backward ? wordLeftOf(cursor, lines) : wordRightOf(cursor, lines);
    if (isSamePos(target, cursor)) return;
    buffer.replace(cursor, target, '', 'deleting');
  }

  /** Ctrl/Cmd との組み合わせ。コピー・貼り付けなどはブラウザに任せる(false を返す) */
  private runShortcut(key: string, shift: boolean): boolean {
    const { buffer } = this;
    switch (key) {
      case 'f':
        this.find.open(false);
        return true;
      case 'h':
        this.find.open(true);
        return true;
      case 'a': { // すべて選択
        const lastLine = buffer.lines.length - 1;
        buffer.anchor = { line: 0, column: 0 };
        buffer.cursor = { line: lastLine, column: buffer.lines[lastLine].length };
        return true;
      }
      case 'z':
      case 'y': { // Ctrl+Y / Ctrl+Shift+Z でやり直し
        if (key === 'y' || shift) buffer.redo();
        else buffer.undo();
        this.completion.close();
        return true;
      }
      case ' ':
        void this.completion.trigger(true);
        return true;
      case 'u': // 選択範囲(なければカーソル位置の語)の大文字小文字を切り替える。ブラウザの「ソースを表示」を抑止するため常に処理する
        this.toggleCaseOfSelection();
        this.completion.close();
        return true;
      default:
        return false;
    }
  }

  /**
   * カーソル直前の「s@」「d@」を展開する(定義は core/specialInput.ts)。展開したら true。
   * 選択範囲があるときは何もしない(Tab は通常のインデントとして働く)。
   */
  private expandSpecialInput(): boolean {
    const { buffer } = this;
    if (buffer.hasSelection()) return false;

    const { cursor, lines } = buffer;
    const match = matchSpecialInput(lines[cursor.line].slice(0, cursor.column));
    if (!match) return false;

    const start = { line: cursor.line, column: cursor.column - match.length };
    buffer.replace(start, cursor, match.before + match.after);
    buffer.cursor = buffer.anchor = positionAfter(start, match.before); // $0 の位置へ
    return true;
  }

  /**
   * Ctrl+U: 選択範囲の大文字小文字を切り替える(すべて大文字なら小文字、それ以外は大文字)。
   * 選択がなければ、カーソルのある語(識別子)が対象。変換後も選択・カーソルはそのまま保つ。
   */
  private toggleCaseOfSelection() {
    const { buffer } = this;
    const { cursor, lines } = buffer;
    const hadSelection = buffer.hasSelection();

    let [start, end] = buffer.selection();
    if (!hadSelection) {
      const range = identifierRangeAt(lines[cursor.line], cursor.column);
      if (!range) return;
      start = { line: cursor.line, column: range[0] };
      end = { line: cursor.line, column: range[1] };
    }

    const original = buffer.doc.rangeText(start, end);
    const converted = toggleCase(original);
    if (converted === original) return; // 英字がない(日本語・数字だけ)なら、履歴にも残さない

    const cursorWasAtStart = isSamePos(cursor, start);
    buffer.replace(start, end, converted);
    if (!hadSelection) {
      buffer.cursor = buffer.anchor = this.clamp(cursor); // 元の位置へ(「ß」→「SS」のように長さが変わっても範囲内に収める)
      return;
    }
    // 選択し直す。選択の向き(どちらにカーソルがあったか)も元のまま
    const newEnd = positionAfter(start, converted);
    buffer.anchor = cursorWasAtStart ? newEnd : start;
    buffer.cursor = cursorWasAtStart ? start : newEnd;
  }

  /** 修飾キーなしのカーソル移動・編集キー(shift = 選択を伸ばす / Shift+Tab) */
  private runPlainKey(key: string, shift: boolean): boolean {
    const { buffer } = this;
    const { lines, cursor } = buffer;
    const [selectionStart, selectionEnd] = buffer.selection();
    const hasSelection = buffer.hasSelection();

    /** カーソルを動かす。Shift を押していれば選択を伸ばし、そうでなければ選択を解除する */
    const moveTo = (position: Pos) => this.moveCursor(position, shift);

    switch (key) {
      case 'ArrowLeft':
        // 選択中に Shift なしで押すと、選択の先頭へ(カーソルは1文字動かさない)
        moveTo(hasSelection && !shift ? selectionStart : positionLeftOf(cursor, lines));
        return true;
      case 'ArrowRight':
        moveTo(hasSelection && !shift ? selectionEnd : positionRightOf(cursor, lines));
        return true;
      case 'ArrowUp':
      case 'ArrowDown':
      case 'PageUp':
      case 'PageDown': {
        const linesPerPage = Math.max(1, Math.floor(this.scroller.clientHeight / LINE_HEIGHT));
        const delta = { PageUp: -linesPerPage, PageDown: linesPerPage, ArrowUp: -1, ArrowDown: 1 }[key];
        this.moveVertically(delta, shift);
        return true;
      }
      case 'Home': // 最初の非空白文字 ⇄ 行頭 を行き来する(VS Code のスマートホーム)
        moveTo(smartHomeOf(cursor, lines));
        return true;
      case 'End':
        moveTo({ line: cursor.line, column: lines[cursor.line].length });
        return true;
      case 'Enter': {
        const currentIndent = /^\s*/.exec(lines[cursor.line])![0]; // 前の行のインデントを引き継ぐ
        buffer.insert('\n' + currentIndent);
        this.completion.close();
        return true;
      }
      case 'Tab':
        this.indent(shift);
        this.completion.close();
        return true;
      case 'Backspace':
      case 'Delete':
        this.deleteKey(key);
        if (this.completion.hasItems) void this.completion.trigger(false); // 候補を出している間は絞り込み直す
        return true;
      case 'Escape':
        this.completion.close();
        return true;
      default:
        return false;
    }
  }

  /** Tab: 1行ならインデントを挿入。複数行選択・Shift+Tab なら行頭をインデント/アウトデント */
  private indent(outdent: boolean) {
    const { buffer } = this;
    const { lines, cursor } = buffer;
    const [selStart, selEnd] = buffer.selection();
    const hasSelection = buffer.hasSelection();
    const unit = this.settings.indent === 'tab' ? '\t' : ' '.repeat(this.settings.indent);

    if (selStart.line === selEnd.line && !outdent) {
      buffer.insert(unit);
      return;
    }

    const firstLine = selStart.line;
    // 選択の末尾が行頭なら、その行は含めない
    const lastLine = selEnd.line > selStart.line && selEnd.column === 0 ? selEnd.line - 1 : selEnd.line;

    let removedOnFirstLine = 0; // Shift+Tab で先頭行から取り除いた文字数(カーソルを戻す量)
    const changedLines = lines.slice(firstLine, lastLine + 1).map((line, index) => {
      if (!outdent) return unit + line;

      const outdented = line.replace(/^(?:\t| {1,2})/, ''); // タブ1つ、または半角スペース1〜2個
      if (index === 0) removedOnFirstLine = line.length - outdented.length;
      return outdented;
    });
    buffer.replace(
      { line: firstLine, column: 0 },
      { line: lastLine, column: lines[lastLine].length },
      changedLines.join('\n'),
    );

    if (hasSelection) {
      // 選択があれば、変更した行全体を選択し直す
      buffer.anchor = { line: firstLine, column: 0 };
      buffer.cursor = { line: lastLine, column: buffer.lines[lastLine].length };
    } else {
      buffer.cursor = buffer.anchor = { line: cursor.line, column: Math.max(0, cursor.column - removedOnFirstLine) };
    }
  }

  /** Backspace / Delete。選択があれば選択を削除。連続した削除は Undo を1回にまとめる */
  private deleteKey(key: string) {
    const { buffer } = this;
    const { lines, cursor } = buffer;

    if (buffer.hasSelection()) {
      buffer.insert('');
      return;
    }

    if (key === 'Backspace') {
      if (cursor.column > 0) {
        buffer.replace({ line: cursor.line, column: cursor.column - 1 }, cursor, '', 'deleting');
      } else if (cursor.line > 0) { // 行頭: 前の行末までさかのぼって、改行を消す
        buffer.replace({ line: cursor.line - 1, column: lines[cursor.line - 1].length }, cursor, '', 'deleting');
      }
    } else if (cursor.column < lines[cursor.line].length) {
      buffer.replace(cursor, { line: cursor.line, column: cursor.column + 1 }, '', 'deleting');
    } else if (cursor.line < lines.length - 1) { // 行末: 次の行の頭までを消して、改行を消す
      buffer.replace(cursor, { line: cursor.line + 1, column: 0 }, '', 'deleting');
    }
  }

  /** 位置を文書内に収める */
  private clamp(position: Pos): Pos {
    const lines = this.buffer.lines;
    const line = Math.max(0, Math.min(lines.length - 1, position.line));
    return { line, column: Math.max(0, Math.min(lines[line].length, position.column)) };
  }
}

/** 1文字左の位置。行頭なら前の行末、文書の先頭ならそのまま */
function positionLeftOf(cursor: Pos, lines: string[]): Pos {
  if (cursor.column > 0) return { line: cursor.line, column: cursor.column - 1 };
  if (cursor.line > 0) return { line: cursor.line - 1, column: lines[cursor.line - 1].length };
  return cursor;
}

/** 1文字右の位置。行末なら次の行頭、文書の末尾ならそのまま */
function positionRightOf(cursor: Pos, lines: string[]): Pos {
  if (cursor.column < lines[cursor.line].length) return { line: cursor.line, column: cursor.column + 1 };
  if (cursor.line < lines.length - 1) return { line: cursor.line + 1, column: 0 };
  return cursor;
}

/** Home の移動先。最初の非空白文字の位置にいなければそこへ、すでにそこにいれば行頭へ */
function smartHomeOf(cursor: Pos, lines: string[]): Pos {
  const firstNonBlank = Math.max(0, lines[cursor.line].search(/\S/)); // 空白だけの行は 0
  return { line: cursor.line, column: cursor.column === firstNonBlank ? 0 : firstNonBlank };
}

/** 1単語左の位置。行頭なら前の行末 */
function wordLeftOf(cursor: Pos, lines: string[]): Pos {
  if (cursor.column > 0) return { line: cursor.line, column: wordStartBefore(lines[cursor.line], cursor.column) };
  return positionLeftOf(cursor, lines);
}

/** 1単語右の位置(単語の末尾)。行末なら次の行頭 */
function wordRightOf(cursor: Pos, lines: string[]): Pos {
  if (cursor.column < lines[cursor.line].length) return { line: cursor.line, column: wordEndAfter(lines[cursor.line], cursor.column) };
  return positionRightOf(cursor, lines);
}

/** undefined のキーを取り除く(スプレッドで既定値を上書きしないように) */
function definedOnly<T extends object>(options: T): Partial<T> {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Partial<T>;
}
