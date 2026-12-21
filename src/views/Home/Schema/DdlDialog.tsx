import { createMemo, createSignal, For, Index, Show, type JSX } from 'solid-js'
import { createStore, produce } from 'solid-js/store'
import { Modal } from '../../../components/ui/Modal'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import {
  FK_ACTIONS,
  applyDdl,
  buildDdl,
  buildViewSql,
  cloneDef,
  emptyTableDef,
  loadContext,
  loadObjectSql,
  loadTableDef,
  newColumn,
  newFk,
  newId,
  newTriggerSql,
  toScript,
  triggerName,
  type BuildResult,
  type FkAction,
  type Issue,
  type TableDef,
} from '../../../lib/ddl'
import './DdlDialog.css'

export interface DdlTarget {
  kind: 'table' | 'view'
  /** 編集する名前。null なら新規作成 */
  name: string | null
}

export interface DdlDialogProps {
  target: DdlTarget
  onClose: () => void
  /** 作った SQL を Query タブに開く */
  onOpenQuery: (sql: string, title: string) => void
}

const TYPE_SUGGESTIONS = ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'INT', 'VARCHAR(255)', 'BOOLEAN', 'DATE', 'DATETIME', 'TIMESTAMP', 'ANY']
const MODE_LABEL: Record<BuildResult['mode'], string> = {
  create: 'CREATE TABLE（新規作成）',
  alter: 'ALTER TABLE などで変更',
  rebuild: 'テーブルを作り直して変更',
  none: '変更なし',
}
const ISSUE_MARK: Record<Issue['level'], string> = { error: '✕', warn: '！', info: 'i' }

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    message.success('SQL をコピーしました')
  } catch (err) {
    message.error(`コピーできませんでした。${err}`)
  }
}

/** 結果（エラー・注意・SQL）を見せるパネル */
function Preview(props: { result: BuildResult; script: string; begin: boolean; setBegin: (v: boolean) => void; onOpenQuery: () => void }) {
  return (
    <div class="ddl-preview">
      <div class="ddl-preview-bar">
        <span class="ddl-mode" classList={{ 'ddl-mode-rebuild': props.result.mode === 'rebuild' }}>
          {MODE_LABEL[props.result.mode]}
        </span>
        <button class="ui-btn" onClick={() => void copyText(props.script)}>
          コピー
        </button>
        <button class="ui-btn ui-btn-ghost" disabled={props.result.steps.length === 0} onClick={props.onOpenQuery} title="新しい Query タブに開きます（末尾の COMMIT; を実行すると確定します）">
          Query で開く
        </button>
        <label class="ddl-check" title="コピーした SQL を、Query 画面以外で実行するとき用">
          <input type="checkbox" checked={props.begin} onChange={e => props.setBegin(e.currentTarget.checked)} /> BEGIN; を付ける
        </label>
      </div>
      <Show when={props.result.issues.length > 0 || props.result.reasons.length > 0}>
        <ul class="ddl-issues">
          <For each={props.result.issues}>
            {issue => (
              <li class={`ddl-issue ddl-issue-${issue.level}`}>
                <b>{ISSUE_MARK[issue.level]}</b> {issue.text}
              </li>
            )}
          </For>
          <Show when={props.result.mode === 'rebuild'}>
            <li class="ddl-issue ddl-issue-info">
              <b>i</b> ALTER TABLE では変更できないため、テーブルを作り直します：{props.result.reasons.join(' ')}
            </li>
          </Show>
        </ul>
      </Show>
      <textarea class="ddl-sql" readOnly spellcheck={false} value={props.script} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// テーブル
// ---------------------------------------------------------------------------

type Tab = 'cols' | 'cons' | 'idx' | 'trg'

function TableEditor(props: { name: string | null; onClose: () => void; onOpenQuery: DdlDialogProps['onOpenQuery'] }) {
  const store = useStore()
  const database = store.database

  let loadError = ''
  let orig: TableDef | null = null
  try {
    orig = props.name ? loadTableDef(database, props.name) : null
  } catch (e) {
    loadError = errText(e)
  }
  const ctx = loadContext(database, props.name ?? undefined)

  const [def, setDef] = createStore<TableDef>(orig ? cloneDef(orig) : emptyTableDef())
  const [tab, setTab] = createSignal<Tab>('cols')
  const [force, setForce] = createSignal(false)
  const [begin, setBegin] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [open, setOpen] = createSignal<Set<number>>(new Set())

  // ストアの中身をすべて読んで、ふつうのオブジェクトにする（変更を追跡させる）
  const plain = createMemo(() => JSON.parse(JSON.stringify(def)) as TableDef)
  const result = createMemo(() => buildDdl(plain(), orig, ctx, force()))
  const script = createMemo(() => toScript(result(), { begin: begin() }))
  const hasError = () => result().issues.some(i => i.level === 'error')

  /** Query タブに開き、ダイアログは閉じる（開いたタブが見えるように） */
  const openInQuery = (sql: string, title: string) => {
    props.onOpenQuery(sql, title)
    props.onClose()
    message.info('Query タブに開きました。実行して、末尾の COMMIT; まで通すと確定します')
  }

  // ---- 列の操作 ----
  const uniqueColName = () => {
    const used = new Set(def.columns.map(c => c.name.toLowerCase()))
    for (let i = def.columns.length + 1; ; i++) if (!used.has(`column${i}`)) return `column${i}`
  }
  const renumberPk = (d: TableDef) => {
    d.columns
      .filter(c => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .forEach((c, i) => (c.pk = i + 1))
  }
  const setCol = <K extends keyof TableDef['columns'][number]>(id: number, key: K, value: TableDef['columns'][number][K]) => setDef('columns', c => c.id === id, key, value)
  const addColumn = () => setDef('columns', cs => [...cs, newColumn(uniqueColName())])
  const removeColumn = (id: number) =>
    setDef(
      produce(d => {
        d.columns = d.columns.filter(c => c.id !== id)
        d.fks = d.fks.filter(f => !f.cols.includes(id))
        d.uniques = d.uniques.map(u => ({ ...u, cols: u.cols.filter(x => x !== id) })).filter(u => u.cols.length >= 2)
        d.indexes = d.indexes.map(i => ({ ...i, cols: i.cols.filter(c => c.colId !== id) })).filter(i => i.cols.length > 0)
        renumberPk(d)
      }),
    )
  const moveColumn = (id: number, delta: -1 | 1) =>
    setDef(
      produce(d => {
        const i = d.columns.findIndex(c => c.id === id)
        const j = i + delta
        if (i < 0 || j < 0 || j >= d.columns.length) return
        ;[d.columns[i], d.columns[j]] = [d.columns[j], d.columns[i]]
      }),
    )
  const togglePk = (id: number, on: boolean) =>
    setDef(
      produce(d => {
        const c = d.columns.find(x => x.id === id)!
        if (on) c.pk = Math.max(0, ...d.columns.map(x => x.pk)) + 1
        else {
          c.pk = 0
          c.autoIncrement = false
          renumberPk(d)
        }
      }),
    )
  const toggleAuto = (id: number, on: boolean) =>
    setDef(
      produce(d => {
        const c = d.columns.find(x => x.id === id)!
        c.autoIncrement = on
        if (on) c.type = 'INTEGER'
      }),
    )
  const toggleOpen = (id: number) =>
    setOpen(s => {
      const n = new Set(s)
      if (!n.delete(id)) n.add(id)
      return n
    })

  const colName = (id: number) => def.columns.find(c => c.id === id)?.name ?? '?'

  // ---- 外部キーの操作 ----
  const refTableNames = (current: string) => {
    const names = ctx.tables.map(t => t.name)
    for (const extra of [def.name.trim(), current]) if (extra && !names.some(n => n.toLowerCase() === extra.toLowerCase())) names.push(extra)
    return names
  }
  const refColumnNames = (table: string) => {
    const lower = table.toLowerCase()
    if (lower && (lower === def.name.trim().toLowerCase() || lower === orig?.name.toLowerCase())) return def.columns.map(c => c.name)
    return ctx.tables.find(t => t.name.toLowerCase() === lower)?.columns ?? []
  }
  const updFk = (id: number, fn: (f: TableDef['fks'][number]) => void) => setDef('fks', f => f.id === id, produce(fn))
  const addFk = () =>
    setDef('fks', fs => [...fs, { ...newFk(), cols: def.columns.length ? [def.columns[0].id] : [], refCols: [''] }])

  // ---- インデックス・トリガー ----
  const addIndex = () => {
    const used = new Set([...ctx.objects, ...def.indexes.map(i => i.name.toLowerCase())])
    let n = def.indexes.length + 1
    const base = `idx_${def.name.trim() || 'table'}_`
    while (used.has(`${base}${n}`.toLowerCase())) n++
    setDef('indexes', xs => [...xs, { id: newId(), name: `${base}${n}`, unique: false, cols: def.columns[0] ? [{ colId: def.columns[0].id, expr: '', desc: false }] : [], where: '' }])
  }
  const updIndex = (id: number, fn: (i: TableDef['indexes'][number]) => void) => setDef('indexes', i => i.id === id, produce(fn))
  const addTrigger = () => setDef('triggers', ts => [...ts, { id: newId(), sql: newTriggerSql(def.name.trim()) }])

  const apply = () => {
    if (hasError() || result().mode === 'none') return
    setBusy(true)
    try {
      applyDdl(database, result())
      database.refresh()
      store.notify()
      message.success(orig ? 'テーブルを変更しました（ファイルに残すには Save してください）' : 'テーブルを作成しました（ファイルに残すには Save してください）')
      props.onClose()
    } catch (e) {
      message.error(`適用できませんでした（変更は取り消されました）。${errText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const tabButton = (key: Tab, label: string, count?: number) => (
    <button classList={{ 'ddl-tab-on': tab() === key }} onClick={() => setTab(key)}>
      {label}
      <Show when={count}>
        <span class="ddl-count">{count}</span>
      </Show>
    </button>
  )

  // value はアクセサで受け取る（値が変わっても <select> を作り直さない）
  const select = (value: () => string, onChange: (v: string) => void, options: JSX.Element) => (
    <select class="ddl-in" value={value()} onChange={e => onChange(e.currentTarget.value)}>
      {options}
    </select>
  )

  return (
    <Modal
      title={orig ? `DDL エディタ — ${orig.name}` : 'DDL エディタ — 新しいテーブル'}
      open
      width="min(1180px, 96vw)"
      okText={orig ? '変更を適用' : 'テーブルを作成'}
      okDisabled={hasError() || result().mode === 'none' || !!loadError}
      confirmLoading={busy()}
      maskClosable={false}
      onOk={apply}
      cancelText="閉じる"
      onCancel={props.onClose}
    >
      <Show when={!loadError} fallback={<div class="ddl-issue ddl-issue-error">テーブルの定義を読めませんでした。{loadError}</div>}>
        <div class="ddl-dlg">
          <datalist id="ddl-types">
            <For each={TYPE_SUGGESTIONS}>{t => <option value={t} />}</For>
          </datalist>

          <div class="ddl-head">
            <label class="ddl-field">
              テーブル名
              <input class="ddl-in ddl-name" value={def.name} placeholder="table_name" onInput={e => setDef('name', e.currentTarget.value)} ref={el => !orig && setTimeout(() => el.focus())} />
            </label>
            <label class="ddl-check" title="主キーで並んだ、ROWID の無いテーブルにする">
              <input type="checkbox" checked={def.withoutRowid} onChange={e => setDef('withoutRowid', e.currentTarget.checked)} /> WITHOUT ROWID
            </label>
            <label class="ddl-check" title="列の型を厳密に守らせる（INT / INTEGER / REAL / TEXT / BLOB / ANY）">
              <input type="checkbox" checked={def.strict} onChange={e => setDef('strict', e.currentTarget.checked)} /> STRICT
            </label>
            <Show when={orig}>
              <label class="ddl-check" title="ALTER TABLE で済む変更でも、SQLite 公式の「作り直し」の手順で変更する">
                <input type="checkbox" checked={force()} onChange={e => setForce(e.currentTarget.checked)} /> 作り直し方式を使う
              </label>
              <span class="ddl-muted">{orig!.rowCount.toLocaleString()} 行</span>
            </Show>
          </div>

          <div class="ddl-tabs">
            {tabButton('cols', '列', def.columns.length)}
            {tabButton('cons', '外部キー・制約', def.fks.length + def.uniques.length + def.checks.length)}
            {tabButton('idx', 'インデックス', def.indexes.length)}
            {tabButton('trg', 'トリガー', def.triggers.length)}
          </div>

          <div class="ddl-pane">
            {/* ---------------- 列 ---------------- */}
            <Show when={tab() === 'cols'}>
              <table class="ddl-grid">
                <thead>
                  <tr>
                    <th class="ddl-w-move" />
                    <th>列名</th>
                    <th class="ddl-w-type">型</th>
                    <th class="ddl-w-flag" title="PRIMARY KEY（複数選ぶと複合主キー。数字は順番）">
                      PK
                    </th>
                    <th class="ddl-w-flag" title="AUTOINCREMENT（型が INTEGER の主キー 1 列だけ）">
                      AI
                    </th>
                    <th class="ddl-w-flag">NN</th>
                    <th class="ddl-w-flag">UQ</th>
                    <th class="ddl-w-def">DEFAULT</th>
                    <th class="ddl-w-act" />
                  </tr>
                </thead>
                <tbody>
                  <For each={def.columns}>
                    {(c, i) => (
                      <>
                        <tr>
                          <td class="ddl-move">
                            <button class="ddl-icon" disabled={i() === 0} onClick={() => moveColumn(c.id, -1)} title="上へ">
                              ▲
                            </button>
                            <button class="ddl-icon" disabled={i() === def.columns.length - 1} onClick={() => moveColumn(c.id, 1)} title="下へ">
                              ▼
                            </button>
                          </td>
                          <td>
                            <input class="ddl-in" value={c.name} onInput={e => setCol(c.id, 'name', e.currentTarget.value)} spellcheck={false} />
                          </td>
                          <td>
                            <input class="ddl-in" list="ddl-types" value={c.type} onInput={e => setCol(c.id, 'type', e.currentTarget.value)} spellcheck={false} />
                          </td>
                          <td class="ddl-flag">
                            <input type="checkbox" checked={c.pk > 0} onChange={e => togglePk(c.id, e.currentTarget.checked)} />
                            <Show when={def.columns.filter(x => x.pk > 0).length > 1 && c.pk > 0}>
                              <sup>{c.pk}</sup>
                            </Show>
                          </td>
                          <td class="ddl-flag">
                            <input type="checkbox" checked={c.autoIncrement} disabled={!(c.pk > 0)} onChange={e => toggleAuto(c.id, e.currentTarget.checked)} />
                          </td>
                          <td class="ddl-flag">
                            <input type="checkbox" checked={c.notNull} onChange={e => setCol(c.id, 'notNull', e.currentTarget.checked)} />
                          </td>
                          <td class="ddl-flag">
                            <input type="checkbox" checked={c.unique} onChange={e => setCol(c.id, 'unique', e.currentTarget.checked)} />
                          </td>
                          <td>
                            <input class="ddl-in" value={c.default} disabled={!!c.generated.trim()} placeholder={c.generated.trim() ? '（生成列）' : "例: 0 / 'abc' / CURRENT_TIMESTAMP"} onInput={e => setCol(c.id, 'default', e.currentTarget.value)} spellcheck={false} />
                          </td>
                          <td class="ddl-act">
                            <button class="ddl-icon" classList={{ 'ddl-icon-on': open().has(c.id) || !!(c.collate || c.check || c.generated) }} onClick={() => toggleOpen(c.id)} title="COLLATE / CHECK / 生成列">
                              ⋯
                            </button>
                            <button class="ddl-icon ddl-danger" onClick={() => removeColumn(c.id)} title="この列を削除">
                              ✕
                            </button>
                          </td>
                        </tr>
                        <Show when={open().has(c.id) || !!(c.collate || c.check || c.generated)}>
                          <tr class="ddl-sub">
                            <td />
                            <td colSpan={8}>
                              <div class="ddl-sub-row">
                                <label>
                                  COLLATE
                                  <input class="ddl-in ddl-in-s" list="ddl-collations" value={c.collate} placeholder="NOCASE" onInput={e => setCol(c.id, 'collate', e.currentTarget.value)} spellcheck={false} />
                                </label>
                                <label class="ddl-grow">
                                  CHECK
                                  <input class="ddl-in" value={c.check} placeholder={`例: ${c.name || 'col'} > 0`} onInput={e => setCol(c.id, 'check', e.currentTarget.value)} spellcheck={false} />
                                </label>
                                <label class="ddl-grow">
                                  生成列の式
                                  <input class="ddl-in" value={c.generated} placeholder="例: price * qty（空なら通常の列）" onInput={e => setCol(c.id, 'generated', e.currentTarget.value)} spellcheck={false} />
                                </label>
                                <label class="ddl-check">
                                  <input type="checkbox" checked={c.genStored} disabled={!c.generated.trim()} onChange={e => setCol(c.id, 'genStored', e.currentTarget.checked)} /> STORED
                                </label>
                              </div>
                            </td>
                          </tr>
                        </Show>
                      </>
                    )}
                  </For>
                </tbody>
              </table>
              <datalist id="ddl-collations">
                <option value="BINARY" />
                <option value="NOCASE" />
                <option value="RTRIM" />
              </datalist>
              <button class="ui-btn ui-btn-ghost ddl-add" onClick={addColumn}>
                ＋ 列を追加
              </button>
            </Show>

            {/* ---------------- 外部キー・制約 ---------------- */}
            <Show when={tab() === 'cons'}>
              <h4 class="ddl-h">外部キー</h4>
              <For each={def.fks}>
                {fk => (
                  <div class="ddl-card">
                    <div class="ddl-card-head">
                      <label>
                        参照先テーブル
                        {select(
                          () => fk.refTable,
                          v => updFk(fk.id, f => ((f.refTable = v), (f.refCols = f.cols.map(() => '')))),
                          <>
                            <option value="">（選択）</option>
                            <For each={refTableNames(fk.refTable)}>{n => <option value={n}>{n}</option>}</For>
                          </>,
                        )}
                      </label>
                      <label>
                        ON DELETE
                        {select(() => fk.onDelete, v => updFk(fk.id, f => (f.onDelete = v as FkAction)), <For each={FK_ACTIONS}>{a => <option value={a}>{a}</option>}</For>)}
                      </label>
                      <label>
                        ON UPDATE
                        {select(() => fk.onUpdate, v => updFk(fk.id, f => (f.onUpdate = v as FkAction)), <For each={FK_ACTIONS}>{a => <option value={a}>{a}</option>}</For>)}
                      </label>
                      <button class="ui-btn ui-btn-danger ddl-right" onClick={() => setDef('fks', xs => xs.filter(x => x.id !== fk.id))}>
                        この外部キーを削除
                      </button>
                    </div>
                    <Index each={fk.cols}>
                      {(cid, i) => (
                        <div class="ddl-pair">
                          {select(
                            () => String(cid()),
                            v => updFk(fk.id, f => (f.cols[i] = Number(v))),
                            <For each={def.columns}>{c => <option value={String(c.id)}>{c.name || '（名前なし）'}</option>}</For>,
                          )}
                          <span class="ddl-arrow">→</span>
                          {select(
                            () => fk.refCols[i] ?? '',
                            v =>
                              updFk(fk.id, f => {
                                while (f.refCols.length < f.cols.length) f.refCols.push('')
                                f.refCols[i] = v
                              }),
                            <>
                              <option value="">（参照先の主キー）</option>
                              <For each={refColumnNames(fk.refTable)}>{n => <option value={n}>{n}</option>}</For>
                            </>,
                          )}
                          <button
                            class="ddl-icon"
                            disabled={fk.cols.length <= 1}
                            onClick={() =>
                              updFk(fk.id, f => {
                                f.cols.splice(i, 1)
                                f.refCols.splice(i, 1)
                              })
                            }
                            title="この対応を削除"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </Index>
                    <button
                      class="ui-btn"
                      disabled={def.columns.length === 0}
                      onClick={() =>
                        updFk(fk.id, f => {
                          f.cols.push(def.columns[0].id)
                          while (f.refCols.length < f.cols.length) f.refCols.push('')
                        })
                      }
                    >
                      ＋ 列を足す（複合キー）
                    </button>
                  </div>
                )}
              </For>
              <button class="ui-btn ui-btn-ghost ddl-add" disabled={def.columns.length === 0} onClick={addFk}>
                ＋ 外部キーを追加
              </button>

              <h4 class="ddl-h">UNIQUE（複数列）</h4>
              <p class="ddl-muted">1 列だけの UNIQUE は、「列」タブの UQ で付けます。</p>
              <For each={def.uniques}>
                {u => (
                  <div class="ddl-card">
                    <div class="ddl-chips">
                      <For each={def.columns}>
                        {c => (
                          <label class="ddl-chip" classList={{ 'ddl-chip-on': u.cols.includes(c.id) }}>
                            <input
                              type="checkbox"
                              checked={u.cols.includes(c.id)}
                              onChange={e => setDef('uniques', x => x.id === u.id, 'cols', cs => (e.currentTarget.checked ? [...cs, c.id] : cs.filter(x => x !== c.id)))}
                            />
                            {c.name || '（名前なし）'}
                          </label>
                        )}
                      </For>
                      <button class="ui-btn ui-btn-danger ddl-right" onClick={() => setDef('uniques', xs => xs.filter(x => x.id !== u.id))}>
                        削除
                      </button>
                    </div>
                  </div>
                )}
              </For>
              <button class="ui-btn ui-btn-ghost ddl-add" disabled={def.columns.length < 2} onClick={() => setDef('uniques', xs => [...xs, { id: newId(), cols: def.columns.slice(0, 2).map(c => c.id) }])}>
                ＋ UNIQUE を追加
              </button>

              <h4 class="ddl-h">CHECK（テーブル）</h4>
              <Index each={def.checks}>
                {(ck, i) => (
                  <div class="ddl-pair">
                    <input class="ddl-in" value={ck()} placeholder="例: start_date <= end_date" spellcheck={false} onInput={e => setDef('checks', i, e.currentTarget.value)} />
                    <button class="ddl-icon ddl-danger" onClick={() => setDef('checks', xs => xs.filter((_, k) => k !== i))}>
                      ✕
                    </button>
                  </div>
                )}
              </Index>
              <button class="ui-btn ui-btn-ghost ddl-add" onClick={() => setDef('checks', xs => [...xs, ''])}>
                ＋ CHECK を追加
              </button>
            </Show>

            {/* ---------------- インデックス ---------------- */}
            <Show when={tab() === 'idx'}>
              <For each={def.indexes}>
                {idx => (
                  <div class="ddl-card">
                    <div class="ddl-card-head">
                      <label class="ddl-grow">
                        名前
                        <input class="ddl-in" value={idx.name} onInput={e => updIndex(idx.id, i => (i.name = e.currentTarget.value))} spellcheck={false} />
                      </label>
                      <label class="ddl-check">
                        <input type="checkbox" checked={idx.unique} onChange={e => updIndex(idx.id, i => (i.unique = e.currentTarget.checked))} /> UNIQUE
                      </label>
                      <button class="ui-btn ui-btn-danger ddl-right" onClick={() => setDef('indexes', xs => xs.filter(x => x.id !== idx.id))}>
                        このインデックスを削除
                      </button>
                    </div>
                    <Index each={idx.cols}>
                      {(ic, i) => (
                        <div class="ddl-pair">
                          {select(
                            () => (ic().colId === undefined ? 'expr' : String(ic().colId)),
                            v =>
                              updIndex(idx.id, x => {
                                if (v === 'expr') {
                                  x.cols[i].expr = x.cols[i].expr || colName(x.cols[i].colId ?? -1)
                                  x.cols[i].colId = undefined
                                } else x.cols[i].colId = Number(v)
                              }),
                            <>
                              <For each={def.columns}>{c => <option value={String(c.id)}>{c.name || '（名前なし）'}</option>}</For>
                              <option value="expr">（式を書く）</option>
                            </>,
                          )}
                          <Show when={ic().colId === undefined}>
                            <input class="ddl-in" value={ic().expr} placeholder="例: lower(name)" spellcheck={false} onInput={e => updIndex(idx.id, x => (x.cols[i].expr = e.currentTarget.value))} />
                          </Show>
                          <label class="ddl-check">
                            <input type="checkbox" checked={ic().desc} onChange={e => updIndex(idx.id, x => (x.cols[i].desc = e.currentTarget.checked))} /> DESC
                          </label>
                          <button class="ddl-icon" onClick={() => updIndex(idx.id, x => x.cols.splice(i, 1))} title="この列を外す">
                            ✕
                          </button>
                        </div>
                      )}
                    </Index>
                    <div class="ddl-card-head">
                      <button class="ui-btn" disabled={def.columns.length === 0} onClick={() => updIndex(idx.id, x => x.cols.push({ colId: def.columns[0].id, expr: '', desc: false }))}>
                        ＋ 列を足す
                      </button>
                      <label class="ddl-grow">
                        WHERE（部分インデックス）
                        <input class="ddl-in" value={idx.where} placeholder="例: deleted_at IS NULL" spellcheck={false} onInput={e => updIndex(idx.id, x => (x.where = e.currentTarget.value))} />
                      </label>
                    </div>
                  </div>
                )}
              </For>
              <Show when={def.indexes.length === 0}>
                <p class="ddl-muted">インデックスはありません。</p>
              </Show>
              <button class="ui-btn ui-btn-ghost ddl-add" disabled={def.columns.length === 0} onClick={addIndex}>
                ＋ インデックスを追加
              </button>
            </Show>

            {/* ---------------- トリガー ---------------- */}
            <Show when={tab() === 'trg'}>
              <p class="ddl-muted">SQL を書き換えたトリガーは、いったん削除して作り直します。書き換えていないトリガーはそのままです。</p>
              <For each={def.triggers}>
                {t => (
                  <div class="ddl-card">
                    <div class="ddl-card-head">
                      <b>{triggerName(t.sql) || '（名前を読み取れません）'}</b>
                      <Show when={t.origSql !== undefined && t.sql !== t.origSql}>
                        <span class="ddl-tag">変更あり</span>
                      </Show>
                      <Show when={t.origSql === undefined}>
                        <span class="ddl-tag ddl-tag-new">新規</span>
                      </Show>
                      <button class="ui-btn ui-btn-danger ddl-right" onClick={() => setDef('triggers', xs => xs.filter(x => x.id !== t.id))}>
                        削除
                      </button>
                    </div>
                    <textarea class="ddl-trigger" rows={7} spellcheck={false} value={t.sql} onInput={e => setDef('triggers', x => x.id === t.id, 'sql', e.currentTarget.value)} />
                  </div>
                )}
              </For>
              <Show when={def.triggers.length === 0}>
                <p class="ddl-muted">トリガーはありません。</p>
              </Show>
              <button class="ui-btn ui-btn-ghost ddl-add" onClick={addTrigger}>
                ＋ トリガーを追加
              </button>
            </Show>
          </div>

          <Preview result={result()} script={script()} begin={begin()} setBegin={setBegin} onOpenQuery={() => openInQuery(toScript(result(), { begin: false }), def.name.trim() || 'DDL')} />
        </div>
      </Show>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// ビュー
// ---------------------------------------------------------------------------

function ViewEditor(props: { name: string | null; onClose: () => void; onOpenQuery: DdlDialogProps['onOpenQuery'] }) {
  const store = useStore()
  const database = store.database
  const loaded = props.name ? loadObjectSql(database, props.name) : null
  const [sql, setSql] = createSignal(loaded?.sql ?? 'CREATE VIEW view_name AS\nSELECT *\nFROM table_name')
  const [begin, setBegin] = createSignal(false)
  const [busy, setBusy] = createSignal(false)

  const result = createMemo<BuildResult>(() => {
    const issues: Issue[] = []
    if (!/^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?VIEW\b/i.test(sql())) issues.push({ level: 'error', text: 'SQL が「CREATE VIEW 名前 AS …」で始まっていません。' })
    const steps = buildViewSql(props.name, sql())
    const same = props.name !== null && sql().trim() === (loaded?.sql ?? '').trim()
    return { mode: same ? 'none' : 'alter', reasons: [], steps: same ? [] : steps, issues, needsFkOff: false, usesLegacy: false }
  })
  const script = createMemo(() => toScript(result(), { begin: begin() }))
  const hasError = () => result().issues.some(i => i.level === 'error')

  /** Query タブに開き、ダイアログは閉じる（開いたタブが見えるように） */
  const openInQuery = (sql: string, title: string) => {
    props.onOpenQuery(sql, title)
    props.onClose()
    message.info('Query タブに開きました。実行して、末尾の COMMIT; まで通すと確定します')
  }

  const apply = () => {
    if (hasError() || result().mode === 'none') return
    setBusy(true)
    try {
      applyDdl(database, result())
      database.refresh()
      store.notify()
      message.success(props.name ? 'ビューを変更しました' : 'ビューを作成しました')
      props.onClose()
    } catch (e) {
      message.error(`適用できませんでした（変更は取り消されました）。${errText(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={props.name ? `DDL エディタ — ビュー ${props.name}` : 'DDL エディタ — 新しいビュー'}
      open
      width="min(900px, 96vw)"
      okText={props.name ? '変更を適用' : 'ビューを作成'}
      okDisabled={hasError() || result().mode === 'none'}
      confirmLoading={busy()}
      maskClosable={false}
      onOk={apply}
      cancelText="閉じる"
      onCancel={props.onClose}
    >
      <div class="ddl-dlg ddl-dlg-view">
        <p class="ddl-muted">ビューの定義（CREATE VIEW）を書き換えます。適用すると、いったん削除して作り直します。</p>
        <textarea class="ddl-trigger ddl-view-sql" spellcheck={false} value={sql()} onInput={e => setSql(e.currentTarget.value)} />
        <Preview result={result()} script={script()} begin={begin()} setBegin={setBegin} onOpenQuery={() => openInQuery(toScript(result(), { begin: false }), 'DDL')} />
      </div>
    </Modal>
  )
}

export default function DdlDialog(props: DdlDialogProps) {
  return (
    <Show when={props.target.kind === 'view'} fallback={<TableEditor name={props.target.name} onClose={props.onClose} onOpenQuery={props.onOpenQuery} />}>
      <ViewEditor name={props.target.name} onClose={props.onClose} onOpenQuery={props.onOpenQuery} />
    </Show>
  )
}
