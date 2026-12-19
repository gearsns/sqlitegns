import { createMemo, createSignal, Show, type Accessor, type JSX } from 'solid-js';
import {
  CanvasTableGrid,
  defaultCellRenderer,
  drawCellBackground,
  drawNullText,
  type CellRenderContext,
  type CellValue,
  type GridController,
  type GridStore,
} from '../../../components/CanvasTableGrid';
import { SqlEditor, insertAroundSelection, type SqlEditorInstance } from '../../../components/sql-editor/SqlEditor';
import { SqlCode } from '../../../components/SqlCode';
import { AutoComplete } from '../../../components/ui/AutoComplete';
import { Icon } from '../../../components/ui/Icon';
import { Splitter } from '../../../components/ui/Splitter';
import { useStore } from '../../../store';
import type { BatchItem, FieldInfo } from '../../../lib/database';
import { databaseProvider } from '../../../lib/schemaProvider';
import { blobKey, estimateColWidths, isBlobPlaceholderText, recordBlobCells, sameValue, toCellValue } from '../../../lib/cells';
import { message } from '../../../components/ui/toast';
import { GRID_ROW_HEIGHT, GRID_THEME, rowHeaderWidth } from '../../../lib/gridTheme';
import { parseComment, quoteIdentifier, splitSql } from '../../../lib/sqlText';

// ---- 見た目（Handsontable 版の CSS: modified / addrow / remove / readonly / newrow 相当。NULL は薄い斜体の「NULL」で表示） ----
const COLOR_MODIFIED = '#ffefd5'; // papayawhip
const COLOR_ADDROW = '#f0f8ff'; // aliceblue
const COLOR_REMOVE = 'rgba(109, 109, 109, 0.2)';
const COLOR_READONLY = 'rgba(109, 109, 109, 0.2)';
const COLOR_NEWROW = '#f5f5f5'; // whitesmoke
const COLOR_ERROR_TEXT = '#cf1322';

/** 「delete?」列のチェック状態。1 / "1" / "x" など、空・0・false 以外は ON として扱う */
const isChecked = (value: CellValue | undefined): boolean => {
  return (
    value !== null
    && value !== undefined
    && value !== ''
    && value !== 0
    && value !== '0'
    && String(value).toLowerCase() !== 'false'
  );
};

/** 検索 1 回ぶんの結果。グリッドは列数を後から変えられないので、検索のたびに作り直す */
interface EditGridView {
  kind: 'grid';
  tableName: string;
  headers: FieldInfo[];
  colHeaders: string[];
  /** グリッドに渡す値。各行の末尾が「delete?」列。最後に入力用の空行がつく（主キーか ROWID があるとき） */
  data: CellValue[][];
  /** 取得直後の値（削除列なし）。変更の有無と、更新・削除のキーに使う */
  orgData: CellValue[][];
  /**
   * 取得したときに BLOB だったセルの位置（`blobKey(行, 列)`）。グリッドの値は `[BLOB n bytes]` という表示用の文字列なので、
   * 書き戻すと BLOB が文字列で上書きされてしまう。そのため、位置で判断して読み取り専用にする。
   */
  blobCells: Set<string>;
  hasUniqueKey: boolean;
  /** 行を特定するキーが無くて編集できないときの理由（ビューなど） */
  noKeyMessage: string;
  /** 入力用の空行がある（最終行がそれ） */
  hasSpareRow: boolean;
  errors: Accessor<Map<number, string>>;
  setErrors: (errors: Map<number, string>) => void;
}
interface EditMessageView {
  kind: 'message';
  sql?: string;
  text: string;
}
type EditView = EditGridView | EditMessageView;

export default function Edit(props: { initialTable?: string; onEditor?: (editor: SqlEditorInstance) => void }) {
  const store = useStore();
  const [tablename, setTablename] = createSignal(props.initialTable ?? '') // 右クリックから開いたときはテーブル名を入れるだけ（検索は Search / Ctrl+Enter で）;
  const [view, setView] = createSignal<EditView | null>(null);
  const [comment, setComment] = createSignal<JSX.Element>('');
  const [committing, setCommitting] = createSignal(false);
  let editor: SqlEditorInstance | undefined;
  let gridStore: GridStore | undefined;
  let gridCtrl: GridController | undefined;
  // フィルターの状態表示用（gridStore は ref で後から入る変数で、リアクティブではないので、signal にも入れる）
  const [gridStoreSignal, setGridStoreSignal] = createSignal<GridStore>();

  const gridView = createMemo(() => {
    const currentView = view();
    return currentView?.kind === 'grid' ? currentView : undefined;
  });
  const messageView = createMemo(() => {
    const currentView = view();
    return currentView?.kind === 'message' ? currentView : undefined;
  });

  const provider = () => {
    store.version();
    return databaseProvider(store.database);
  };

  // テーブル名の候補（あいまい検索: 入力した文字が順に含まれていれば候補にする）
  const options = createMemo(() => {
    store.version();
    const tables = store.database.table_info;
    const text = tablename();
    if (text.length === 0) {
      return tables.slice(0, 21).map(t => t.name);
    }
    const re = new RegExp(`.*${text.split('').map(escapeRegExp).join('.*')}.*`, 'i');
    return tables
      .filter(t => re.test(t.name))
      .map(t => t.name);
  });

  // ------------------------------------------------------------------ 検索
  const search = () => {
    const database = store.database;
    const tableName = tablename().trim();
    if (!database.db) {
      setView({ kind: 'message', text: 'file open' });
      return;
    }
    const text = editor?.getValue() ?? '';
    const sqlArray = splitSql(text);
    // 主キーの無いテーブルは、ROWID を先頭列に足して行を特定する
    const tableInfo = database.table_info.find(t => t.name === tableName);
    const rowid = tableInfo?.rowid;
    const selectList = rowid ? `${rowid}, *` : '*';
    const data: CellValue[][] = [];
    const blobCells = new Set<string>();
    const pushRow = (raw: unknown[]) => {
      recordBlobCells(blobCells, data.length, raw);
      data.push(raw.map(toCellValue));
    };
    let maxnum = -1;

    if (text.trim().length == 0) {
      try {
        for (const tret of database.exec(`select ${selectList} from ${quoteIdentifier(tableName)}`)) {
          for (const row of tret.values) {
            pushRow(row);
          }
        }
      } catch (e) {
        setView({ kind: 'message', text: String(e) });
        return;
      }
    }
    for (const sql of sqlArray) {
      const tmpSql = sql.trim();
      if (tmpSql.length === 0) continue;
      const parsed = parseComment(tmpSql);
      if (parsed) {
        if (parsed.option?.key === 'searchmax') {
          maxnum = parseInt(parsed.option.value, 10);
        }
        continue;
      }
      try {
        const stmt = database.prepare(`select ${selectList} from ${quoteIdentifier(tableName)} ${tmpSql}`);
        while (stmt.step()) {
          pushRow(stmt.get());
          if (maxnum > 0 && data.length >= maxnum) {
            break;
          }
        }
        stmt.free();
      } catch (e) {
        setView({ kind: 'message', sql: tmpSql, text: String(e) });
        return;
      }
      if (maxnum > 0 && data.length > maxnum) {
        break;
      }
    }

    // 更新用のユニークキー（主キー）が設定されているかどうか
    const fields = database.fields(tableName);
    if (fields.length == 0) {
      setView({ kind: 'message', text: 'データが見つかりませんでした。' });
      return;
    }
    const rowidField: FieldInfo[] = rowid
      ? [{ cid: -1, name: rowid, type: 'INTEGER', notnull: 1, dflt_value: null, pk: 1, isRowid: true }]
      : [];
    const headers = [...rowidField, ...fields.map(f => ({ ...f }))];
    const colHeaders = headers.map(item => (item.pk ? `${item.name}(*)` : item.name));
    const hasUniqueKey = headers.some(item => item.pk);
    const noKeyMessage = tableInfo?.type === 'view' ? 'A view is read only' : 'A unique index does not exist';
    colHeaders.push('delete?');

    const orgData = data.map(row => [...row]);
    const gridData: CellValue[][] = data.map(row => [...row, null]);
    // 主キーがあれば、入力用の空行を末尾につける。グリッドは 1 行以上必要なので、0 件のときも空行を 1 行置く
    const hasSpareRow = hasUniqueKey || gridData.length === 0;
    if (hasSpareRow) {
      gridData.push(colHeaders.map(() => null));
    }

    const [errors, setErrors] = createSignal(new Map<number, string>());
    setComment('');
    setView({ kind: 'grid', tableName, headers, colHeaders, data: gridData, orgData, blobCells, hasUniqueKey, noKeyMessage, hasSpareRow, errors, setErrors });
  };

  // ------------------------------------------------------------------ 更新
  const commit = () => {
    const currentView = gridView();
    const gs = gridStore;
    if (!currentView || !gs) {
      return;
    }
    setCommitting(true);
    setComment('Update!!');
    currentView.setErrors(new Map());

    const deleteCol = currentView.headers.length;
    const items: BatchItem[] = [];
    const total = gs.totalRows;
    for (let row = 0; row < total; row++) {
      // フィルターで隠れている行も保存の対象なので、表示行ではなくデータ行で全行を見る
      const deleted = isChecked(gs.getDataCell(row, deleteCol));
      if (row < currentView.orgData.length) {
        const org = currentView.orgData[row];
        const keys: Record<string, unknown> = {};
        for (let col = 0; col < currentView.headers.length; col++) {
          if (currentView.headers[col].pk) {
            keys[currentView.headers[col].name] = org[col];
          }
        }
        if (deleted) {
          items.push({ type: 'delete', keys, rowIndex: row + 1 });
        } else {
          const changed: Record<string, unknown> = {};
          for (let col = 0; col < currentView.headers.length; col++) {
            // BLOB のセルは、グリッドの値が表示用の文字列なので、何があっても書き戻さない
            if (currentView.blobCells.has(blobKey(row, col))) continue;
            const value = gs.getDataCell(row, col);
            if (!sameValue(value, org[col])) {
              changed[currentView.headers[col].name] = value;
            }
          }
          if (Object.keys(changed).length > 0) {
            items.push({ type: 'update', keys, data: changed, rowIndex: row + 1 });
          }
        }
      } else if (!deleted && hasInput(gs, row, deleteCol)) {
        // 新規行は「値が入っている行」だけ追加する（Undo/Redo で内容が変わっても現在の状態で判定できる）
        const item: Record<string, unknown> = {};
        for (let col = 0; col < currentView.headers.length; col++) {
          item[currentView.headers[col].name] = gs.getDataCell(row, col);
        }
        items.push({ type: 'insert', data: item, rowIndex: row + 1 });
      }
    }

    if (items.length === 0) {
      setComment('A modified items does not exists.');
      setCommitting(false);
      return;
    }
    const errorList = store.database.batchExecute(currentView.tableName, items);
    if (errorList.length == 0) {
      search(); // 反映後の内容を取り直す
      setComment(`Update:${items.length}`);
    } else {
      const errors = new Map<number, string>();
      for (const error of errorList) {
        errors.set(error.ROW - 1, String(error.ERROR));
      }
      currentView.setErrors(errors);
      setComment(
        <>
          Error：{errorList.length}
          <div class="edit-footer-errors">
            {errorList.map(error => (
              <div>
                Row {error.ROW}: {String(error.ERROR)}
              </div>
            ))}
          </div>
        </>,
      );
    }
    setCommitting(false);
  };

  // ------------------------------------------------------------------ 画面
  const renderGrid = (currentView: EditGridView) => {
    const deleteCol = currentView.headers.length;
    const orgLen = currentView.orgData.length;
    const isSpare = (row: number) =>
      currentView.hasSpareRow
      && gridStore !== undefined
      && row === gridStore.totalRows - 1;
    /** データ行の削除フラグ（引数・値ともデータ行。フィルターで隠れている行も読める） */
    const isDeleted = (row: number) => isChecked(gridStore?.getDataCell(row, deleteCol));
    /** 表示行 → データ行（フィルター中は両者が違う。グリッドのコールバックの row は表示行） */
    const dataRowOf = (row: number) => gridStore?.dataRowOf(row) ?? row;
    /** 取得したときに BLOB だったセルか（既存行のみ） */
    const isBlobCell = (row: number, col: number) => row < orgLen && currentView.blobCells.has(blobKey(row, col));
    // 既存行の主キーは更新のキーに使うので読み取り専用。ROWID の疑似列は、新規行も含めて常に読み取り専用。
    // BLOB のセルも読み取り専用（表示は `[BLOB n bytes]` という文字列で、元のバイト列ではないため）
    const isReadOnlyCell = (row: number, col: number) =>
      col < currentView.headers.length
      && (!!currentView.headers[col].isRowid || (row < orgLen && !!currentView.headers[col].pk) || isBlobCell(row, col));

    const toggleDelete = (row: number) =>
      gridStore?.setCellValue(
        row, deleteCol,
        isChecked(gridStore.getCell(row, deleteCol)) ? null : 1
      );

    /** 選択中の行の削除フラグをまとめて切り替える（1 回の Undo で戻せる） */
    const toggleDeleteSelected = () => {
      const gs = gridStore;
      if (!gs) { return; }
      // 選択範囲は表示行（フィルターで隠れている行は含まれない）。入力用の空行は対象外
      const { r1, r2 } = gs.selection().range;
      const lastShown = gs.rows - 1;
      const last = isSpare(gs.dataRowOf(lastShown)) ? lastShown - 1 : lastShown;
      const to = Math.min(r2, last);
      if (to < r1) { return; }
      let allDeleted = true;
      for (let row = r1; row <= to; row++) {
        if (!isChecked(gs.getCell(row, deleteCol))) {
          allDeleted = false;
          break;
        }
      }
      gs.setRangeValues(
        { r1, c1: deleteCol, r2: to, c2: deleteCol },
        () => (allDeleted ? null : 1)
      );
    }

    /** 末尾に空行を1行追加し、そこへ移動する（INSERT ボタン・Ctrl++） */
    const insertRow = () => {
      const gs = gridStore;
      if (!gs) { return; }
      if (gs.insertRows(1)) {
        // 追加した行は常に見えている最後の行（フィルターの条件に関係なく表示される）
        gridCtrl?.jumpToCell(gs.rows - 1, gs.activeCell().col);
      }
    }

    const cellRenderer = (cellContext: CellRenderContext) => {
      if (cellContext.col === deleteCol) {
        drawCellBackground(cellContext);
        if (!isSpare(cellContext.dataRow)) {
          drawCheckbox(cellContext, isChecked(cellContext.value));
        }
        return;
      }
      defaultCellRenderer(cellContext);
      // 値が NULL のセルは薄い斜体の「NULL」で表示する（空文字 "" は空白のまま）。入力用の空行・追加行は対象外
      if (!isSpare(cellContext.dataRow) && cellContext.dataRow < orgLen) {
        drawNullText(cellContext);
      }
    }

    return (
      <>
        <div class="edit-function-area">
          <Show when={currentView.hasUniqueKey} fallback={<span>{currentView.noKeyMessage}</span>}>
            <button class="ui-btn ui-btn-primary ui-btn-danger" classList={{ 'is-disabled': committing() }} onClick={commit}>
              <Icon name="enter" /> Commit
            </button>
            <span class="ui-divider-v" />
            <span class="ui-btn-group" classList={{ 'is-disabled': committing() }}>
              <button class="ui-btn ui-btn-danger" onClick={() => gridStore?.undo()}>
                <Icon name="undo" /> UNDO
              </button>
              <button class="ui-btn ui-btn-danger" onClick={() => gridStore?.redo()}>
                <Icon name="redo" /> REDO
              </button>
              <button class="ui-btn ui-btn-danger" title="末尾に行を追加する（Ctrl++）" onClick={insertRow}>
                <Icon name="insertRow" /> INSERT
              </button>
              <button class="ui-btn ui-btn-danger" title="選択中の行の削除フラグを切り替える（Ctrl+- / delete? 列のダブルクリックでも切り替えられる）" onClick={toggleDeleteSelected}>
                <Icon name="trash" /> DELETE
              </button>
            </span>
          </Show>
          {/* フィルター中の表示。ヘッダの ▼ / 右クリックで条件を付ける。入力用の空行・追加行は数えない */}
          <Show when={gridStoreSignal()?.filterActive()}>
            <span class="ui-divider-v" />
            <span title="隠れた行も Commit の対象です（表示から外れているだけ）">
              Filter: {(gridStoreSignal()?.rows ?? 0) - (gridStoreSignal()?.totalRows ?? 0) + orgLen} / {orgLen} rows
            </span>
            <button class="ui-btn" title="すべての列のフィルターを解除する" onClick={() => gridStore?.clearFilters()}>
              Clear filter
            </button>
          </Show>
        </div>
        <div class="edit-grid">
          <CanvasTableGrid
            options={{
              rows: currentView.data.length,
              cols: currentView.colHeaders.length,
              data: currentView.data,
              columnHeaderLabel: currentView.colHeaders,
              // 行ヘッダ: エラーのある行は ⚠、削除予定の行は × を付ける
              rowHeaderLabel: row => `${currentView.errors().has(row) ? '⚠' : ''}${isDeleted(row) ? '×' : ''}${row + 1}`,
              colWidths: [...estimateColWidths(currentView.colHeaders.slice(0, deleteCol), currentView.data), 72],
              defaultRowHeight: GRID_ROW_HEIGHT,
              headerHeight: GRID_ROW_HEIGHT,
              headerWidth: rowHeaderWidth(currentView.data.length, 14),
              // 最終行（入力用の空行）に値を入れると、新しい空行が末尾に増える
              autoAppendRows: currentView.hasUniqueKey ? 1 : 0,
              // 列ヘッダの ▼ / 右クリックで絞り込める。入力用の空行・新規に追加した行（orgLen 以降）は、条件に関係なく常に表示する。
              // 隠れた行も gridData に残るので、Commit・Undo/Redo は全行が対象
              filter: { keepRow: (row: number) => row >= orgLen },
            }}
            readOnly={!currentView.hasUniqueKey}
            // 主キー・ROWID・BLOB のセルは、編集の開始・入力・Delete・貼り付けなどの入口で止める（範囲操作では、そのセルだけ飛ばす）
            isCellLocked={isReadOnlyCell}
            onLockedCellEdit={info => {
              message.error(
                isBlobCell(info.row, info.col)
                  ? 'BLOB のセルは Edit では編集できません（表示の [BLOB n bytes] は元のバイト列ではありません）。'
                  : '読み取り専用のセル（主キー・ROWID・BLOB）は、変更していません。',
              );
            }}
            distinguishNull
            theme={GRID_THEME}
            refStore={s => {
              gridStore = s;
              setGridStoreSignal(s);
            }}
            ref={c => (gridCtrl = c)}
            onInsertRows={insertRow}
            onDeleteRows={toggleDeleteSelected}
            cellRenderer={cellRenderer}
            // row は表示行。errors・orgData・isSpare などはデータ行で持っているので、ここで直す（フィルター中は両者が違う）
            getCellFormat={(displayRow, col, { value }) => {
              const row = dataRowOf(displayRow);
              const failed = currentView.errors().has(row);
              const color = failed ? COLOR_ERROR_TEXT : undefined;
              // 優先順位は Handsontable 版の CSS と同じ: newrow > readonly > remove > addrow > modified
              if (isSpare(row)) {
                return { background: COLOR_NEWROW };
              }
              const deleted = isDeleted(row);
              if (col === deleteCol) {
                return deleted
                  ? { background: COLOR_REMOVE, color }
                  : color ? { color } : undefined;
              }
              if (deleted) {
                return { background: COLOR_REMOVE, color };
              }
              if (row < orgLen) {
                if (currentView.headers[col].pk || isBlobCell(row, col)) {
                  return { background: COLOR_READONLY, color };
                }
                return !sameValue(
                  currentView.orgData[row][col], value
                )
                  ? { background: COLOR_MODIFIED, color }
                  : color
                    ? { color }
                    : undefined;
              }
              return { background: currentView.headers[col].isRowid ? COLOR_READONLY : COLOR_ADDROW, color };
            }}
            onChange={(row, col, value, helpers) => {
              // 読み取り専用のセルへの編集は isCellLocked で入口で止めているので、ここは最後の防御（Undo/Redo など、それ以外の経路）。
              // 範囲の貼り付け・Delete・Ctrl+D では、onChange は先頭のセルについて 1 回だけ呼ばれ、変わったセルの全部は helpers.edits に入る。
              // なので、先頭だけでなく全部を見る（先頭だけだと、範囲に含まれる主キー・BLOB のセルが素通りする）
              const edits = helpers.edits ?? [{ row, col, before: null, after: value }];
              const reverts: { row: number; col: number; value: CellValue }[] = [];
              let blobLocked = false;
              let blobText = false;
              for (const edit of edits) {
                const original: CellValue = edit.row < orgLen ? currentView.orgData[edit.row][edit.col] : null;
                // 読み取り専用のセル（既存行の主キー・ROWID・BLOB）の書き換えは、元に戻す（Handsontable 版の readOnly 相当）
                if (isReadOnlyCell(edit.row, edit.col)) {
                  if (!sameValue(edit.after, original)) {
                    reverts.push({ row: edit.row, col: edit.col, value: original });
                    if (isBlobCell(edit.row, edit.col)) blobLocked = true;
                  }
                  continue;
                }
                // 結果表などからコピーした `[BLOB n bytes]`（表示用の文字列）を貼り付けて、列に文字列として書き込んでしまうのを防ぐ。
                // もともとその文字列が入っている TEXT のセルは、変えていなければそのまま
                if (edit.col < currentView.headers.length && isBlobPlaceholderText(edit.after) && !(edit.row < orgLen && sameValue(edit.after, original))) {
                  reverts.push({ row: edit.row, col: edit.col, value: original });
                  blobText = true;
                }
              }
              if (reverts.length > 0) helpers.mergeEdits(reverts);
              if (blobLocked) message.error('BLOB のセルは Edit では編集できません（元の値に戻しました）。');
              if (blobText) message.error('「[BLOB n bytes]」は BLOB の表示用の文字列なので、セルには入れられません（元に戻しました）。');
            }}
            onCellDoubleClick={info => {
              // info.row は表示行
              if (info.col === deleteCol) {
                if (currentView.hasUniqueKey && !isSpare(dataRowOf(info.row))) {
                  toggleDelete(info.row);
                }
                return false;
              }
              if (isReadOnlyCell(dataRowOf(info.row), info.col)) {
                return false;
              }
            }}
            style={{ 'min-height': '0' }}
          />
        </div>
      </>
    )
  };

  return (
    <div class="edit-root">
      <Splitter
        position="horizontal"
        initialSize="90%"
        primary={
          <Splitter
            position="horizontal"
            initialSize="40%"
            primary={
              <div class="edit-top">
                <div class="edit-toolbar">
                  <AutoComplete value={tablename()} options={options()} placeholder="Enter table name here" onChange={setTablename} onSubmit={search} />
                  <span class="ui-divider-v" />
                  <span class="ui-btn-group">
                    <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, '#', ';')}>
                      COMMENT
                    </button>
                    <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, '#searchmax=', ';')}>
                      MAXNUM
                    </button>
                  </span>
                </div>
                <div class="edit-editor">
                  {/* 入力したテーブルのカラムを補完に使う（検索 SQL は `select * from <テーブル> <ここの SQL>` で実行されるため、FROM なしでも補完できる） */}
                  <SqlEditor
                    ref={e => {
                      editor = e
                      props.onEditor?.(e)
                    }}
                    provider={provider()}
                    implicitTable={tablename().trim()}
                    onSubmit={search}
                    style={{ width: '100%', height: '100%' }}
                  />
                </div>
              </div>
            }
            secondary={
              <div class="edit-result">
                {/* keyed: 検索のたびにグリッドを作り直す（列数・行数を後から変えられないため） */}
                <Show when={gridView()} keyed>
                  {v => renderGrid(v)}
                </Show>
                <Show when={messageView()} keyed>
                  {m => (
                    <div class="edit-message">
                      <Show when={m.sql}>
                        <SqlCode sql={m.sql!} />
                      </Show>
                      <div>{m.text}</div>
                    </div>
                  )}
                </Show>
              </div>
            }
          />
        }
        secondary={<div class="edit-footer">{comment()}</div>}
      />
    </div>
  )
}

/** データ行のデータ列（delete? 列を除く）のどれかに値が入っているか */
const hasInput = (gs: GridStore, row: number, colCount: number): boolean => {
  for (let col = 0; col < colCount; col++) {
    if (gs.getDataCell(row, col) !== null) {
      return true;
    }
  }
  return false;
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 「delete?」列のチェックボックス */
function drawCheckbox(cellContext: CellRenderContext, checked: boolean) {
  const { ctx, rect } = cellContext;
  const size = 12;
  const x = Math.round(rect.x + rect.w / 2 - size / 2) + 0.5;
  const y = Math.round(rect.y + rect.h / 2 - size / 2) + 0.5;
  ctx.strokeStyle = checked ? '#ff4d4f' : '#8c8c8c';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, size, size);
  if (checked) {
    ctx.fillStyle = '#ff4d4f';
    ctx.fillRect(x, y, size, size);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x + 2.5, y + 6.5);
    ctx.lineTo(x + 5, y + 9);
    ctx.lineTo(x + 9.5, y + 3.5);
    ctx.stroke();
  }
}
