import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { CanvasTableGrid, defaultCellRenderer, drawNullText, type CellValue } from '../../../components/CanvasTableGrid'
import { Modal } from '../../../components/ui/Modal'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import Database from '../../../lib/database'
import { estimateColWidths } from '../../../lib/cells'
import { GRID_ROW_HEIGHT, GRID_THEME, rowHeaderWidth } from '../../../lib/gridTheme'
import { diffSchema, type SchemaDiff } from '../../../lib/schemaDiff'
import SchemaPane from './SchemaPane'
import { buildDiffSql, defaultKeys, diffTable, displayValue, listTables, orient, type Row, type TableDiff, type TableEntry } from '../../../lib/diff'
import './DiffDialog.css'

/** 行の種類ごとの背景色と、先頭の記号列の文字色 */
const ROW_BG = { del: '#fff1f0', upd: '#fffbe6', ins: '#f6ffed' } as const
const MARK_COLOR = { del: '#cf1322', upd: '#ad8b00', ins: '#389e0d' } as const
const MARK = { del: '−', upd: '~', ins: '+' } as const
/** 変更されたセルの背景色 */
const CHANGED_CELL_BG = '#ffe58f'
/** SQL を画面に出す文字数の上限（コピー・保存・Query への受け渡しは全文） */
const SQL_VIEW_MAX = 200_000
/** これを超える文数だと、Query 画面での実行が重くなることを知らせる */
const MANY_STATEMENTS = 1000

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError'

/** ファイル選択ダイアログで、比較する DB ファイルを選ぶ。キャンセルしたら null */
const pickDbFile = () =>
  new Promise<File | null>(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })

/** 計算中に例外が出ても、そのテーブルだけエラー扱いにして続ける */
function safeDiff(a: Database, b: Database, entry: TableEntry, keys: string[]): TableDiff {
  try {
    return diffTable(a, b, entry, keys)
  } catch (e) {
    return { name: entry.name, status: 'error', columns: [], colsOnlyA: [], colsOnlyB: [], typeDiffs: [], keyCols: keys, added: [], removed: [], changed: [], countA: 0, countB: 0, createSql: [], error: String(e) }
  }
}

interface ViewRow {
  kind: 'del' | 'upd' | 'ins'
  /** 表示する行（変更のときは target 側の値） */
  row: Row
  /** 変更のときの、source 側の値と、違う列の位置 */
  from?: Row
  cols?: number[]
}

export interface DiffDialogProps {
  onClose: () => void
  /** 差分 SQL を Query タブに開く */
  onOpenQuery: (sql: string, title: string) => void
}

/** 差分 SQL のタブ。タブを開いたときだけ SQL を作る（巨大な差分で、画面を開いただけで固まらないように） */
function SqlPane(props: { diffs: TableDiff[]; swapped: boolean; sourceName: string; targetName: string; onOpenQuery: (sql: string) => void }) {
  const [begin, setBegin] = createSignal(true)
  const options = (withBegin: boolean) => ({ swapped: props.swapped, sourceName: props.sourceName, targetName: props.targetName, begin: withBegin })
  const result = createMemo(() => buildDiffSql(props.diffs, options(begin())))
  const shown = () => (result().sql.length > SQL_VIEW_MAX ? result().sql.slice(0, SQL_VIEW_MAX) + '\n-- …（表示はここまで。コピー・保存では全文が対象です）' : result().sql)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result().sql)
      message.success('SQL をコピーしました')
    } catch (err) {
      message.error(`コピーできませんでした。${err}`)
    }
  }
  const save = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([result().sql], { type: 'text/plain;charset=utf-8' }))
    a.download = `diff_${props.sourceName.replace(/\.[^.]*$/, '')}_to_${props.targetName.replace(/\.[^.]*$/, '')}.sql`
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div class="diff-sql">
      <div class="diff-sql-bar">
        <button class="ui-btn" onClick={() => void copy()}>
          コピー
        </button>
        <button class="ui-btn" onClick={save}>
          .sql を保存
        </button>
        <button
          class="ui-btn ui-btn-primary"
          disabled={props.swapped}
          title={props.swapped ? '向きを入れ替えている間は B 向けの SQL です。いま開いている DB（A）には実行できません' : 'BEGIN を除いた SQL を新しい Query タブに開きます（末尾の COMMIT; を実行すると確定します）'}
          onClick={() => props.onOpenQuery(buildDiffSql(props.diffs, options(false)).sql)}
        >
          Query で開く
        </button>
        <label class="diff-check">
          <input type="checkbox" checked={begin()} onChange={e => setBegin(e.currentTarget.checked)} /> BEGIN; を付ける
        </label>
        <span class="diff-muted">
          INSERT {result().inserts} / UPDATE {result().updates} / DELETE {result().deletes}
        </span>
      </div>
      <Show when={result().statements > MANY_STATEMENTS}>
        <div class="diff-warn">文が {result().statements} 件あります。Query タブで実行すると結果欄が長くなり重くなるので、.sql に保存して実行する方法もあります。</div>
      </Show>
      <textarea class="diff-sql-text" readOnly spellcheck={false} value={shown()} />
    </div>
  )
}

/** 現在開いている DB（A）と、選んだ別ファイル（B）の差分を見る・差分 SQL を作るダイアログ */
export default function DiffDialog(props: DiffDialogProps) {
  const store = useStore()
  const dbA = store.database
  const nameA = () => dbA.file?.name ?? '(新規 DB)'

  const [dbB, setDbB] = createSignal<Database | null>(null)
  const [nameB, setNameB] = createSignal('')
  const [busy, setBusy] = createSignal('')

  const [entries, setEntries] = createSignal<TableEntry[]>([])
  const [diffs, setDiffs] = createSignal<Record<string, TableDiff>>({})
  const [selected, setSelected] = createSignal('')
  /** 差分 SQL に含めるテーブル */
  const [checked, setChecked] = createSignal<Set<string>>(new Set())
  /** false: A を B に合わせる（SQL は A に実行） / true: B を A に合わせる */
  const [swapped, setSwapped] = createSignal(false)
  const [tab, setTab] = createSignal<'rows' | 'schema' | 'sql'>('rows')
  /** 列・型・制約・インデックス・トリガー・ビューの差（計算できなかったときは null） */
  const [schema, setSchema] = createSignal<SchemaDiff | null>(null)
  const [show, setShow] = createSignal({ ins: true, upd: true, del: true })

  onCleanup(() => dbB()?.close())

  const sourceName = () => (swapped() ? nameB() : nameA())
  const targetName = () => (swapped() ? nameA() : nameB())
  const sourceRole = () => (swapped() ? 'B' : 'A')
  const targetRole = () => (swapped() ? 'A' : 'B')

  const compareAll = async (b: Database) => {
    const list = listTables(dbA, b)
    const result: Record<string, TableDiff> = {}
    for (let i = 0; i < list.length; i++) {
      setBusy(`比較中… ${i + 1} / ${list.length}  ${list[i].name}`)
      await tick()
      result[list[i].name] = safeDiff(dbA, b, list[i], defaultKeys(dbA, b, list[i]))
    }
    try {
      setBusy('スキーマを比較中…')
      await tick()
      setSchema(diffSchema(dbA, b, list))
    } catch (err) {
      setSchema(null)
      message.error(`スキーマの比較に失敗しました。${err}`)
    }
    setEntries(list)
    setDiffs(result)
    setChecked(new Set(list.filter(e => result[e.name].status !== 'same' && result[e.name].status !== 'error').map(e => e.name)))
    setSelected((list.find(e => result[e.name].status !== 'same') ?? list[0])?.name ?? '')
  }

  /** B のファイルを読み込んで、全テーブルを比較する（ファイル選択・ドラッグ＆ドロップの共通処理） */
  const loadB = async (file: File) => {
    if (busy()) return
    setBusy('読み込み中…')
    const db = new Database()
    try {
      await db.open(file)
      dbB()?.close()
      setDbB(db)
      setNameB(file.name)
      await compareAll(db)
    } catch (err) {
      // 読み込めなかったファイルは捨てて、いまの B（あれば）をそのまま残す
      if (dbB() !== db) db.close()
      if (!isAbort(err)) message.error(`ファイルを開けませんでした（SQLite のファイルではない可能性があります）。${err}`)
    } finally {
      setBusy('')
    }
  }

  const pickB = async () => {
    const file = await pickDbFile()
    if (file) await loadB(file)
  }

  // ---- ドラッグ＆ドロップ（ダイアログ全体が受け皿）
  const [dragOver, setDragOver] = createSignal(false)
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragOver(true)
  }
  const onDragLeave = (e: DragEvent) => {
    // 子要素への出入りでは消さない（ダイアログの外に出たときだけ）
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setDragOver(false)
  }
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer!.files)
    if (files.length > 1) message.info('B にできるのは 1 ファイルです。先頭のファイルを使います')
    if (files[0]) void loadB(files[0])
  }

  /** 比較キーを変えて、そのテーブルだけ計算し直す */
  const changeKeys = async (name: string, keys: string[]) => {
    const b = dbB()
    const entry = entries().find(e => e.name === name)
    if (!b || !entry) return
    setBusy(`比較中… ${name}`)
    await tick()
    const d = safeDiff(dbA, b, entry, keys)
    setDiffs(m => ({ ...m, [name]: d }))
    if (d.status === 'same' || d.status === 'error') {
      setChecked(s => {
        const n = new Set(s)
        n.delete(name)
        return n
      })
    }
    setBusy('')
  }

  const toggleKey = (col: string, on: boolean) => {
    const d = current()
    if (!d) return
    const keys = new Set(d.keyCols)
    if (on) keys.add(col)
    else keys.delete(col)
    void changeKeys(d.name, d.columns.filter(c => keys.has(c)))
  }

  /** テーブルごとの、スキーマの違いの数（片方にしかないテーブルは、別のタグで出すので除く） */
  const schemaCount = (name: string) => {
    const t = schema()?.tables.find(x => x.name === name)
    return t && t.status === 'diff' ? t.changes.length : 0
  }

  const current = createMemo(() => diffs()[selected()])
  const oriented = createMemo(() => {
    const d = current()
    return d ? orient(d, swapped()) : null
  })

  const viewRows = createMemo<ViewRow[]>(() => {
    const o = oriented()
    if (!o) return []
    const f = show()
    const out: ViewRow[] = []
    if (f.del) for (const r of o.toDelete) out.push({ kind: 'del', row: r })
    if (f.upd) for (const u of o.toUpdate) out.push({ kind: 'upd', row: u.to, from: u.from, cols: u.cols })
    if (f.ins) for (const r of o.toInsert) out.push({ kind: 'ins', row: r })
    return out
  })

  const keyLower = createMemo(() => new Set((current()?.keyCols ?? []).map(k => k.toLowerCase())))

  /** グリッドに渡すデータ。先頭列は +/−/~ の記号、変更のセルは「旧 → 新」の文字列にする */
  interface GridData {
    data: CellValue[][]
    headers: string[]
    widths: number[]
    kinds: ViewRow['kind'][]
    changedCols: (number[] | undefined)[]
  }
  const toCell = (v: unknown): CellValue => (v === null || v === undefined ? null : typeof v === 'number' || typeof v === 'string' ? v : displayValue(v).text)
  const gridData = createMemo<GridData | null>(() => {
    const d = current()
    const rows = viewRows()
    if (!d || d.status === 'error' || rows.length === 0) return null
    const keys = keyLower()
    const headers = ['', ...d.columns.map(c => (keys.has(c.toLowerCase()) ? `${c} 🔑` : c))]
    const data: CellValue[][] = []
    const kinds: ViewRow['kind'][] = []
    const changedCols: (number[] | undefined)[] = []
    for (const r of rows) {
      const line: CellValue[] = [MARK[r.kind]]
      for (let i = 0; i < d.columns.length; i++) {
        if (r.kind === 'upd' && r.cols!.includes(i)) line.push(`${displayValue(r.from![i]).text} → ${displayValue(r.row[i]).text}`)
        else line.push(toCell(r.row[i]))
      }
      data.push(line)
      kinds.push(r.kind)
      changedCols.push(r.cols)
    }
    const widths = estimateColWidths(headers, data)
    widths[0] = 32
    return { data, headers, widths, kinds, changedCols }
  })

  const counts = (d: TableDiff) => {
    const o = orient(d, swapped())
    return { ins: o.toInsert.length, upd: o.toUpdate.length, del: o.toDelete.length }
  }

  const statusLabel = (d: TableDiff) => (d.status === 'same' ? '同一' : d.status === 'onlyA' ? 'A のみ' : d.status === 'onlyB' ? 'B のみ' : d.status === 'error' ? 'エラー' : '')

  const sqlTargets = createMemo(() => entries().flatMap(e => (checked().has(e.name) && diffs()[e.name] ? [diffs()[e.name]] : [])))
  const toggleChecked = (name: string, on: boolean) =>
    setChecked(s => {
      const n = new Set(s)
      if (on) n.add(name)
      else n.delete(name)
      return n
    })
  const selectable = () => entries().filter(e => diffs()[e.name] && diffs()[e.name].status !== 'same' && diffs()[e.name].status !== 'error').map(e => e.name)
  const allChecked = () => selectable().length > 0 && selectable().every(n => checked().has(n))

  const total = createMemo(() => {
    let ins = 0
    let upd = 0
    let del = 0
    for (const d of Object.values(diffs())) {
      if (d.status === 'error') continue
      const c = counts(d)
      ins += c.ins
      upd += c.upd
      del += c.del
    }
    return { ins, upd, del }
  })

  return (
    <Modal title="Compare DB（差分比較）" open width="1200px" okText="閉じる" hideCancel maskClosable={false} onOk={props.onClose} onCancel={props.onClose}>
      <div class="diff-dlg" classList={{ 'diff-drop-over': dragOver() }} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        <Show when={dragOver()}>
          <div class="diff-drop-hint">ここにドロップして B にする</div>
        </Show>
        <div class="diff-head">
          <div class="diff-side">
            <span class="diff-role">A</span>
            <span class="diff-fname" title={nameA()}>
              {nameA()}
            </span>
            <span class="diff-muted">（いま開いている DB）</span>
          </div>
          <button class="ui-btn" disabled={!dbB()} onClick={() => setSwapped(v => !v)} title="SQL を実行する側と、合わせる目標を入れ替えます">
            ⇄ 向きを入れ替える
          </button>
          <div class="diff-side">
            <span class="diff-role">B</span>
            <span class="diff-fname" title={nameB()}>
              {nameB() || '(未選択)'}
            </span>
            <button class="ui-btn" disabled={!!busy()} onClick={() => void pickB()}>
              {dbB() ? '別のファイルを選ぶ…（ドロップでも可）' : 'ファイルを選ぶ…'}
            </button>
          </div>
        </div>

        <Show when={busy()}>
          <div class="diff-busy">{busy()}</div>
        </Show>

        <Show
          when={dbB()}
          fallback={
            <div class="diff-empty">
              <p>B にするデータベースのファイルを選ぶか、このダイアログにドラッグ＆ドロップすると、A（いま開いている DB）との差分を計算します。</p>
              <p class="diff-muted">昨日と今日の DB、インポート前後の DB などを、テーブルごとに追加・削除・変更の行で、また列の追加・型の変更などのスキーマの違いで比べられます。</p>
              <button class="ui-btn ui-btn-primary" disabled={!!busy()} onClick={() => void pickB()}>
                ファイルを選ぶ…
              </button>
            </div>
          }
        >
          <div class="diff-direction">
            <b>
              {sourceRole()}（{sourceName()}）
            </b>{' '}
            に実行すると{' '}
            <b>
              {targetRole()}（{targetName()}）
            </b>{' '}
            と同じ内容になる向きで表示しています。
            <span class="diff-muted">　合計: +{total().ins} 追加 / ~{total().upd} 変更 / −{total().del} 削除</span>
          </div>

          <div class="diff-body">
            <div class="diff-tables">
              <div class="diff-tables-head">
                <label class="diff-check" title="差分 SQL に含めるテーブル">
                  <input
                    type="checkbox"
                    checked={allChecked()}
                    disabled={selectable().length === 0}
                    onChange={e => setChecked(e.currentTarget.checked ? new Set(selectable()) : new Set())}
                  />
                  SQL に含める
                </label>
              </div>
              <div class="diff-tables-list">
                <For each={entries()} fallback={<div class="diff-muted diff-pad">テーブルがありません</div>}>
                  {e => {
                    const d = () => diffs()[e.name]
                    return (
                      <Show when={d()}>
                        <div class="diff-table-item" classList={{ 'diff-selected': selected() === e.name }} onClick={() => setSelected(e.name)}>
                          <input
                            type="checkbox"
                            checked={checked().has(e.name)}
                            disabled={d().status === 'same' || d().status === 'error'}
                            onClick={ev => ev.stopPropagation()}
                            onChange={ev => toggleChecked(e.name, ev.currentTarget.checked)}
                          />
                          <div class="diff-table-main">
                            <div class="diff-table-name" title={e.name}>
                              {e.name}
                            </div>
                            <div class="diff-table-badges">
                              <Show when={statusLabel(d())}>
                                <span class="diff-tag" classList={{ 'diff-tag-error': d().status === 'error', 'diff-tag-same': d().status === 'same' }}>
                                  {statusLabel(d())}
                                </span>
                              </Show>
                              <Show when={schemaCount(e.name) > 0}>
                                <span class="diff-tag diff-tag-schema" title="スキーマ差分タブで確認できます">
                                  スキーマ差 {schemaCount(e.name)}
                                </span>
                              </Show>
                              <Show when={d().status !== 'same' && d().status !== 'error'}>
                                <span class="diff-n-ins">+{counts(d()).ins}</span>
                                <span class="diff-n-upd">~{counts(d()).upd}</span>
                                <span class="diff-n-del">−{counts(d()).del}</span>
                              </Show>
                            </div>
                          </div>
                        </div>
                      </Show>
                    )
                  }}
                </For>
              </div>
            </div>

            <div class="diff-main">
              <div class="diff-tabs">
                <button classList={{ 'diff-tab-on': tab() === 'rows' }} onClick={() => setTab('rows')}>
                  行の差分
                </button>
                <button classList={{ 'diff-tab-on': tab() === 'schema' }} onClick={() => setTab('schema')}>
                  スキーマ差分（{schema()?.total ?? '-'}）
                </button>
                <button classList={{ 'diff-tab-on': tab() === 'sql' }} onClick={() => setTab('sql')}>
                  差分 SQL（{sqlTargets().length} テーブル）
                </button>
              </div>

              <Show when={tab() === 'sql'}>
                <SqlPane diffs={sqlTargets()} swapped={swapped()} sourceName={sourceName()} targetName={targetName()} onOpenQuery={sql => props.onOpenQuery(sql, 'diff')} />
              </Show>

              <Show when={tab() === 'schema'}>
                <Show when={schema()} keyed fallback={<div class="diff-empty diff-muted">スキーマを比較できませんでした</div>}>
                  {sc => <SchemaPane a={dbA} b={dbB()!} schema={sc} swapped={swapped()} sourceName={sourceName()} targetName={targetName()} onOpenQuery={sql => props.onOpenQuery(sql, 'schema-diff')} />}
                </Show>
              </Show>

              <Show when={tab() === 'rows'}>
                <Show when={current()} fallback={<div class="diff-empty diff-muted">左の一覧からテーブルを選んでください</div>}>
                  {d => (
                    <div class="diff-rows">
                      <div class="diff-info">
                        <b>{d().name}</b>
                        <span class="diff-muted diff-gap">
                          A {d().countA} 行 / B {d().countB} 行
                        </span>
                      </div>
                      <Show when={d().error}>
                        <div class="diff-error">{d().error}</div>
                      </Show>
                      <Show when={d().colsOnlyA.length + d().colsOnlyB.length > 0}>
                        <div class="diff-warn">片方にしかない列は比較していません: {[...d().colsOnlyA.map(c => `A のみ ${c}`), ...d().colsOnlyB.map(c => `B のみ ${c}`)].join(' / ')}</div>
                      </Show>
                      <Show when={d().typeDiffs.length > 0}>
                        <div class="diff-warn">列の型が違います: {d().typeDiffs.join(' / ')}</div>
                      </Show>

                      <Show when={d().columns.length > 0 && !!entries().find(e => e.name === d().name)?.nameA && !!entries().find(e => e.name === d().name)?.nameB}>
                        <div class="diff-keys">
                          <span class="diff-muted">比較キー:</span>
                          <For each={d().columns}>
                            {c => (
                              <label class="diff-check">
                                <input type="checkbox" checked={d().keyCols.includes(c)} disabled={!!busy()} onChange={e => toggleKey(c, e.currentTarget.checked)} /> {c}
                              </label>
                            )}
                          </For>
                          <Show when={d().keyCols.length === 0}>
                            <span class="diff-muted">（キー無し: 全列が一致する行で比較するので、変更は「削除 + 追加」になります）</span>
                          </Show>
                        </div>
                      </Show>

                      <Show when={d().status !== 'error'}>
                        <div class="diff-filters">
                          <label class="diff-check diff-f-ins">
                            <input type="checkbox" checked={show().ins} onChange={e => setShow(s => ({ ...s, ins: e.currentTarget.checked }))} /> + 追加 {oriented()!.toInsert.length}
                          </label>
                          <label class="diff-check diff-f-upd">
                            <input type="checkbox" checked={show().upd} onChange={e => setShow(s => ({ ...s, upd: e.currentTarget.checked }))} /> ~ 変更 {oriented()!.toUpdate.length}
                          </label>
                          <label class="diff-check diff-f-del">
                            <input type="checkbox" checked={show().del} onChange={e => setShow(s => ({ ...s, del: e.currentTarget.checked }))} /> − 削除 {oriented()!.toDelete.length}
                          </label>
                          <span class="diff-muted">　追加 = {targetRole()} にだけある行 / 削除 = {sourceRole()} にだけある行</span>
                        </div>

                        <Show
                          when={gridData()}
                          keyed
                          fallback={<div class="diff-empty diff-muted">{d().status === 'same' ? '差分はありません' : '表示する行がありません'}</div>}
                        >
                          {g => (
                            <div class="diff-grid">
                              <div class="diff-grid-inner">
                                <CanvasTableGrid
                                  options={{
                                    rows: g.data.length,
                                    cols: g.headers.length,
                                    data: g.data,
                                    columnHeaderLabel: g.headers,
                                    colWidths: g.widths,
                                    defaultRowHeight: GRID_ROW_HEIGHT,
                                    headerHeight: GRID_ROW_HEIGHT,
                                    headerWidth: rowHeaderWidth(g.data.length),
                                  }}
                                  readOnly
                                  theme={GRID_THEME}
                                  getCellFormat={(row, col) => {
                                    const kind = g.kinds[row]
                                    if (!kind) return undefined
                                    if (col === 0) return { background: ROW_BG[kind], color: MARK_COLOR[kind], bold: true, align: 'center' }
                                    if (kind === 'upd' && g.changedCols[row]!.includes(col - 1)) return { background: CHANGED_CELL_BG }
                                    return { background: ROW_BG[kind] }
                                  }}
                                  cellRenderer={c => {
                                    defaultCellRenderer(c)
                                    drawNullText(c)
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </Show>
                      </Show>
                    </div>
                  )}
                </Show>
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </Modal>
  )
}
