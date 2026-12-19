import { createSignal, For, Match, onCleanup, onMount, Switch } from 'solid-js';
import {
  CanvasTableGrid,
  defaultCellRenderer,
  drawNullText,
  type CellValue,
  type GridController,
} from '../../../components/CanvasTableGrid';
import {
  SqlEditor,
  insertAroundSelection,
  type SqlEditorInstance,
} from '../../../components/sql-editor/SqlEditor';
import { Splitter } from '../../../components/ui/Splitter';
import { SqlCode } from '../../../components/SqlCode';
import { Icon } from '../../../components/ui/Icon';
import { message } from '../../../components/ui/toast';
import { useStore } from '../../../store';
import { canSavePicker } from '../../../lib/database';
import { databaseProvider } from '../../../lib/schemaProvider';
import { estimateColWidths, recordBlobCells, toCellValue } from '../../../lib/cells';
import {
  GRID_ROW_HEIGHT,
  GRID_SCROLLBAR,
  GRID_THEME,
  rowHeaderWidth,
} from '../../../lib/gridTheme';
import { parseComment, rowsLabel, splitSql, statementVerb } from '../../../lib/sqlText';
import { saveMemo } from '../../../lib/memo';
import { captureResult, planPlaceholders, resolvePlaceholders } from '../../../lib/placeholders';

// ---------------------------------------------------------------------------
// 型
// ---------------------------------------------------------------------------

type QueryResult =
  | { kind: 'comment'; text: string }
  | { kind: 'done'; sql: string; text: string }
  | { kind: 'table'; sql: string; columns: string[]; data: CellValue[][]; blobCells: Set<string> }
  | { kind: 'error'; sql: string; text: string };

type Database = ReturnType<typeof useStore>['database'];

type ExecutionOutcome = {
  results: QueryResult[];
  schemaChanged: boolean;
};

// ---------------------------------------------------------------------------
// Excel 出力
// ---------------------------------------------------------------------------

const EXCEL_FILE_NAME = 'sqlite.xlsx';

const EXCEL_FILE_TYPES: FilePickerAcceptType[] = [
  {
    description: 'Excel',
    accept: {
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
    },
  },
];

/** 保存ダイアログを開いてファイルに書き込む。保存したファイル名を返す */
async function saveWithFilePicker(buffer: ArrayBuffer): Promise<string> {
  const fileHandle = await window.showSaveFilePicker({
    suggestedName: EXCEL_FILE_NAME,
    types: EXCEL_FILE_TYPES,
  });
  const writer = await fileHandle.createWritable();

  await writer.truncate(0);
  await writer.write(buffer);
  await writer.close();

  return fileHandle.name;
}

/** 保存ダイアログが使えないブラウザ向けに、a タグ経由でダウンロードさせる */
function downloadWithAnchor(buffer: ArrayBuffer): void {
  const blob = new Blob([buffer], { type: 'octet-stream' });
  const anchor = document.createElement('a');

  anchor.href = URL.createObjectURL(blob);
  anchor.download = EXCEL_FILE_NAME;
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

/** 結果をそのまま xlsx に書き出す（1 行目が列名） */
async function exportToExcel(columns: string[], data: CellValue[][]): Promise<void> {
  try {
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('SQL');

    sheet.addRows([columns]);
    sheet.addRows(data);

    const buffer = await workbook.xlsx.writeBuffer();

    if (canSavePicker()) {
      const savedFileName = await saveWithFilePicker(buffer);
      message.success(`Exported to ${savedFileName}`);
    } else {
      downloadWithAnchor(buffer);
      message.success(`Exported to ${EXCEL_FILE_NAME}`);
    }
  } catch (error) {
    // 保存ダイアログをユーザーがキャンセルしただけなので、何も表示しない
    const isCancelledByUser = error instanceof DOMException && error.name === 'AbortError';
    if (isCancelledByUser) {
      return;
    }
    message.error(`Error: ${error}`);
  }
}

// ---------------------------------------------------------------------------
// SQL の実行
// ---------------------------------------------------------------------------

/** 結果の行数が上限に達したか（上限が 0 以下なら無制限） */
function hasReachedRowLimit(rowCount: number, maxRows: number): boolean {
  return maxRows > 0 && rowCount >= maxRows;
}

/** トランザクションを終わらせる文か（COMMIT / END / ROLLBACK。ROLLBACK TO は終わらないので除く） */
function isTransactionEndingStatement(sql: string): boolean {
  return /^\s*(commit|end|rollback)(\s+transaction)?\s*;?\s*$/i.test(sql);
}

/** テーブル定義を変える文か（変わったらスキーマ表示を更新する） */
function isSchemaChangingStatement(sql: string): boolean {
  return /(ALTER|CREATE|DROP)/i.test(sql);
}

/** エラーを無視して実行する（rollback など、失敗しても困らない文用） */
function execIgnoringErrors(database: Database, sql: string): void {
  try {
    database.exec(sql);
  } catch {
    // 失敗しても何もしない
  }
}

/** 直前の文で変更された行数を、"Inserted 3 rows" のような文字列にする */
function describeChangedRows(database: Database, sql: string): string {
  const queryResults = database.exec('SELECT CHANGES()');
  const values = queryResults?.[0]?.values;

  if (queryResults?.length !== 1 || values?.length !== 1) {
    return '';
  }

  const changedRowCount = Number(values[0][0]);
  return `${statementVerb(sql)} ${rowsLabel(changedRowCount)}`;
}

/** SQL 文を 1 つ実行して結果を返す。失敗したら例外を投げる */
function runStatement(database: Database, sql: string, maxRows: number): QueryResult {
  const statement = database.prepare(sql);
  const columns = statement.getColumnNames();
  const data: CellValue[][] = [];
  // BLOB のセルの位置（表の値は `[BLOB n bytes]` という文字列になるので、「%項目名:行番号%」で埋め込まないよう覚えておく）
  const blobCells = new Set<string>();

  // 行数の上限は「次の行を読む前」に確認する
  while (!hasReachedRowLimit(data.length, maxRows) && statement.step()) {
    const raw = statement.get();
    recordBlobCells(blobCells, data.length, raw);
    data.push(raw.map(toCellValue));
  }
  statement.free();

  // 列がない文（INSERT / UPDATE など）は変更行数だけ表示する
  if (columns.length === 0) {
    return { kind: 'done', sql, text: describeChangedRows(database, sql) };
  }

  return { kind: 'table', sql, columns, data, blobCells };
}

/**
 * エディタの内容を先頭から順に実行する。
 * 実行結果は常に rollback で取り消す（確定したいときは COMMIT; を書く。COMMIT; の後ろの文は新しいトランザクションに入る）
 */
function runAllStatements(database: Database, editorText: string): ExecutionOutcome {
  const results: QueryResult[] = [];
  let schemaChanged = false;
  let maxRows = -1;
  // 最初の SQL 文の前にトランザクションを開始したか（コメント文は数えない）
  let transactionStarted = false;
  // 「%項目名:行番号%」（前の結果表の値を埋め込む）の準備。省略形「%:行番号%」もここで補う
  const placeholders = planPlaceholders(splitSql(editorText));

  for (const rawSql of placeholders.statements) {
    const sql = rawSql.trim();

    if (sql.length === 0) {
      continue;
    }

    const comment = parseComment(sql);
    if (comment) {
      // "#searchmax=10;" のようなコメントで、以降の結果行数の上限を決める
      if (comment.option?.key === 'searchmax') {
        maxRows = parseInt(comment.option.value, 10);
      }
      results.push({ kind: 'comment', text: comment.text });
      continue;
    }

    if (!database.db) {
      results.push({ kind: 'error', sql, text: 'Error!' });
      continue;
    }

    // 埋め込んだあとの SQL（結果欄に表示する）。埋め込みに失敗したとき（BLOB の値など）は、元の SQL のままエラーにする
    let executableSql = sql;

    try {
      if (!transactionStarted) {
        // 先頭がコメント文でも、最初の SQL 文の前に必ずトランザクションを開始する
        transactionStarted = true;
        database.exec('begin immediate transaction');
      }

      // 前の結果表の値を埋め込む
      executableSql = resolvePlaceholders(sql, placeholders);

      const result = runStatement(database, executableSql, maxRows);
      results.push(result);
      if (result.kind === 'table') {
        captureResult(placeholders, result.columns, result.data, result.blobCells);
      }

      // COMMIT / ROLLBACK のあとも autocommit にならないよう、トランザクションを張り直す
      if (isTransactionEndingStatement(sql)) {
        database.exec('begin immediate transaction');
      }

      if (isSchemaChangingStatement(sql)) {
        schemaChanged = true;
      }
    } catch (error) {
      // エラー後も続きの文を実行できるよう、トランザクションを張り直す
      execIgnoringErrors(database, 'rollback');
      execIgnoringErrors(database, 'begin immediate transaction');
      // VACUUM はトランザクションの中では実行できない。Query は常にトランザクション内で実行するので、案内を添える
      const hint = /^\s*vacuum\b/i.test(executableSql) ? '（Query はトランザクション内で実行するため、VACUUM は Tools → Vacuum から実行してください）' : '';
      results.push({ kind: 'error', sql: executableSql, text: `${String(error)}${hint}` });
    }
  }

  if (transactionStarted) {
    execIgnoringErrors(database, 'rollback');
  }

  return { results, schemaChanged };
}

// ---------------------------------------------------------------------------
// 表示用コンポーネント
// ---------------------------------------------------------------------------

const Divider = (props: { children?: string }) => (
  <div class="ui-divider-h">{props.children ? <span>{props.children}</span> : null}</div>
);

// 検索バーを開いている間の、結果表の最低の高さ(px)
const MIN_GRID_HEIGHT_WHILE_SEARCHING = 130;

/** SELECT の結果表。表示専用（読み取り専用）で、行数が少なければ表の高さを縮める */
function ResultGrid(props: {
  columns: string[];
  data: CellValue[][];
  maxHeight: number;
  gridRef?: (controller: GridController) => void;
}) {
  const columnCount = props.columns.length;
  const hasNoRows = props.data.length === 0;

  // 0 行のときも 1 行ぶん（空行）を出す
  const displayData = hasNoRows ? [Array<CellValue>(columnCount).fill(null)] : props.data;
  const rowCount = displayData.length;

  // 行数ぶんの高さ（ヘッダー行 + スクロールバー + 枠線 2px）
  const heightToFitAllRows = GRID_ROW_HEIGHT * (rowCount + 1) + GRID_SCROLLBAR + 2;

  // 検索バーは表の右上に重なるので、開いている間は小さい表でもデータ行が隠れきらない高さを確保する
  const [gridController, setGridController] = createSignal<GridController>();
  const isSearchOpen = () => gridController()?.search.model.open() ?? false;
  const gridHeight = () =>
    Math.min(props.maxHeight, Math.max(heightToFitAllRows, isSearchOpen() ? MIN_GRID_HEIGHT_WHILE_SEARCHING : 0));

  return (
    <CanvasTableGrid
      options={{
        rows: rowCount,
        cols: columnCount,
        data: displayData,
        columnHeaderLabel: props.columns,
        colWidths: estimateColWidths(props.columns, displayData),
        defaultRowHeight: GRID_ROW_HEIGHT,
        headerHeight: GRID_ROW_HEIGHT,
        headerWidth: rowHeaderWidth(rowCount),
        // 列ヘッダの ▼ / 右クリックで、列の値を選んで絞り込める（0 行のときの空行は対象外）
        filter: !hasNoRows,
      }}
      readOnly
      // NULL は薄い斜体の「NULL」で表示する（空文字 "" は空白のまま）。0 行のときの空行は対象外
      cellRenderer={c => {
        defaultCellRenderer(c);
        if (!hasNoRows) drawNullText(c);
      }}
      ref={controller => {
        setGridController(controller);
        props.gridRef?.(controller);
      }}
      theme={GRID_THEME}
      style={{ height: `${gridHeight()}px`, 'min-height': '0' }}
    />
  );
}

/** 開いている DB のファイル名（新規作成した DB など、名前が無いときは undefined） */
function currentDbName(database: Database): string | undefined {
  return database.fileHandle?.name ?? database.file?.name;
}

/** 実行結果の SQL を、メモに保存するボタン */
function MemoButton(props: { sql: string }) {
  const store = useStore();

  return (
    <button
      class="ui-btn ui-btn-ghost"
      title="この SQL をメモに保存"
      // 結果の SQL は「;」で区切ったあとの文なので、メモには「;」付きの完結した文として残す
      onClick={() => void saveMemo(props.sql.endsWith(';') ? props.sql : `${props.sql};`, currentDbName(store.database))}
    >
      <Icon name="note" />
      Memo
    </button>
  );
}

/** 実行結果 1 件ぶんの表示 */
function QueryResultView(props: { result: QueryResult; gridMaxHeight: number }) {
  // 結果表の検索バーをツールバーのボタンから開くため、表のコントローラーを預かる
  let grid: GridController | undefined;

  return (
    <div class="query-result">
      <Switch>
        <Match when={props.result.kind === 'comment' && props.result}>
          {comment => (
            <>
              <Divider />
              <SqlCode sql={comment().text} />
            </>
          )}
        </Match>

        <Match when={props.result.kind === 'done' && props.result}>
          {done => (
            <>
              <Divider>Query</Divider>
              <div class="query-export">
                <MemoButton sql={done().sql} />
              </div>
              <SqlCode sql={done().sql} />
              <Divider>{done().text}</Divider>
            </>
          )}
        </Match>

        <Match when={props.result.kind === 'table' && props.result}>
          {table => (
            <>
              <Divider>Query</Divider>
              <SqlCode sql={table().sql} />
              <Divider>Result</Divider>
              <div class="query-export">
                <button
                  class="ui-btn ui-btn-ghost"
                  onClick={() => void exportToExcel(table().columns, table().data)}
                >
                  <Icon name="download" />
                  Excel
                </button>
                <button
                  class="ui-btn ui-btn-ghost"
                  title="結果を検索 (表を選択して Ctrl+F)"
                  onClick={() => grid?.search.openBar()}
                >
                  <Icon name="search" />
                  検索
                </button>
                <MemoButton sql={table().sql} />
              </div>
              <ResultGrid
                columns={table().columns}
                data={table().data}
                maxHeight={props.gridMaxHeight}
                gridRef={controller => (grid = controller)}
              />
            </>
          )}
        </Match>

        <Match when={props.result.kind === 'error' && props.result}>
          {failure => (
            <>
              <Divider>Query</Divider>
              <div class="query-export">
                <MemoButton sql={failure().sql} />
              </div>
              <SqlCode sql={failure().sql} />
              <Divider>Result</Divider>
              <div class="query-error">{failure().text}</div>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ページ本体
// ---------------------------------------------------------------------------

const DEFAULT_RESULTS_PANE_HEIGHT = 400;
// 表 1 つがペインの高さを使い切らないよう、少し余白を残す
const RESULTS_PANE_PADDING = 24;
const MIN_GRID_HEIGHT = 120;

export default function Query(props: { initialSql?: string; onEditor?: (editor: SqlEditorInstance) => void }) {
  const store = useStore();
  let editor: SqlEditorInstance | undefined;
  let resultsPaneElement!: HTMLDivElement;

  const [results, setResults] = createSignal<QueryResult[]>([]);
  const [resultsPaneHeight, setResultsPaneHeight] = createSignal(DEFAULT_RESULTS_PANE_HEIGHT);

  // 結果ペインの高さを監視して、表の最大の高さに反映する
  onMount(() => {
    const observer = new ResizeObserver(entries => {
      const newHeight = entries[0].contentRect.height;
      if (newHeight > 0) {
        setResultsPaneHeight(newHeight);
      }
    });

    observer.observe(resultsPaneElement);
    onCleanup(() => observer.disconnect());
  });

  const gridMaxHeight = () => {
    return Math.max(MIN_GRID_HEIGHT, resultsPaneHeight() - RESULTS_PANE_PADDING);
  };

  // store.version() を読むことで、スキーマが変わったら補完候補も作り直される
  const completionProvider = () => {
    store.version();
    return databaseProvider(store.database);
  };

  const executeQuery = () => {
    if (!editor) {
      return;
    }

    const database = store.database;
    const outcome = runAllStatements(database, editor.getValue());

    setResults(outcome.results);

    if (outcome.schemaChanged) {
      // create, drop, alter のあとは、テーブル一覧などを読み直す
      database.refresh();
      store.notify();
    }
  };

  // 選択範囲があればその部分を、なければエディタの全文をメモに保存する
  const saveToMemo = () => {
    if (!editor) {
      return;
    }
    const selected = editor.buffer.selectedText();
    const sql = selected.trim().length > 0 ? selected : editor.getValue();
    void saveMemo(sql, currentDbName(store.database));
  };

  // ツールバーのボタン用。選択範囲の前後に文字を挿入する
  const insertIntoEditor = (before: string, after?: string) => {
    if (!editor) {
      return;
    }
    insertAroundSelection(editor, before, after);
  };

  return (
    <div class="query-root">
      <Splitter
        position="horizontal"
        initialSize="40%"
        primary={
          <div class="query-editor-pane">
            <div class="query-toolbar">
              <button class="ui-btn ui-btn-primary" onClick={executeQuery}>
                <Icon name="play" /> Execute
              </button>

              <span class="ui-divider-v" />

              <span class="ui-btn-group">
                <button class="ui-btn" onClick={() => insertIntoEditor('#', ';')}>
                  COMMENT
                </button>
                <button class="ui-btn" onClick={() => insertIntoEditor('#searchmax=', ';')}>
                  MAXNUM
                </button>
                <button class="ui-btn" onClick={() => insertIntoEditor('COMMIT;')}>
                  COMMIT
                </button>
                <button class="ui-btn" onClick={() => insertIntoEditor('ROLLBACK;')}>
                  ROLLBACK
                </button>
              </span>

              <span class="ui-divider-v" />

              <button class="ui-btn" title="選択範囲(なければ全文)をメモに保存" onClick={saveToMemo}>
                <Icon name="note" /> Memo
              </button>
            </div>

            <div class="query-editor">
              <SqlEditor
                ref={instance => {
                  editor = instance;
                  props.onEditor?.(instance);
                  // テーブルの右クリックから開いたときは、SQL を入れるだけ（実行は Execute / Ctrl+Enter で）
                  if (props.initialSql) {
                    instance.setValue(props.initialSql);
                  }
                }}
                provider={completionProvider()}
                onSubmit={executeQuery}
                style={{ width: '100%', height: '100%' }}
              />
            </div>
          </div>
        }
        secondary={
          <div class="query-results" ref={resultsPaneElement}>
            <For each={results()}>
              {result => <QueryResultView result={result} gridMaxHeight={gridMaxHeight()} />}
            </For>
          </div>
        }
      />
    </div>
  );
}
