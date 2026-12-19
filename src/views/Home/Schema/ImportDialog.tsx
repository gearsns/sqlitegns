import { createEffect, createMemo, createSignal, For, on, onMount, Show } from 'solid-js'
import { Modal } from '../../../components/ui/Modal'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import { DELIMITERS, decodeBytes, detectDelimiter, inferTypes, makeColumnNames, parseCsv, type DelimiterKey, type EncodingKey } from '../../../lib/csv'
import './ImportDialog.css'

const DELIMITER_OPTIONS: { key: DelimiterKey; label: string }[] = [
  { key: 'auto', label: '自動判定' },
  { key: 'comma', label: 'カンマ ( , )' },
  { key: 'tab', label: 'タブ' },
  { key: 'semicolon', label: 'セミコロン ( ; )' },
  { key: 'pipe', label: 'パイプ ( | )' },
]

const ENCODING_OPTIONS: { key: EncodingKey; label: string }[] = [
  { key: 'auto', label: '自動判定' },
  { key: 'utf-8', label: 'UTF-8' },
  { key: 'shift_jis', label: 'Shift_JIS (Windows-31J)' },
  { key: 'euc-jp', label: 'EUC-JP' },
  { key: 'utf-16le', label: 'UTF-16 LE' },
]

const PREVIEW_ROWS = 10
const delimiterName = (d: string) => DELIMITER_OPTIONS.find(o => o.key !== 'auto' && DELIMITERS[o.key as Exclude<DelimiterKey, 'auto'>] === d)?.label ?? d
const formatSize = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

export interface ImportDialogProps {
  file: File
  onClose: () => void
  /** 取り込みが終わったとき（テーブル名と行数） */
  onImported?: (table: string, count: number) => void
}

/** CSV / TSV を、新しいテーブルまたは既存のテーブルへ取り込むダイアログ */
export default function ImportDialog(props: ImportDialogProps) {
  const store = useStore()
  const database = store.database

  const [bytes, setBytes] = createSignal<Uint8Array | null>(null)
  const [loadError, setLoadError] = createSignal('')
  const [busy, setBusy] = createSignal(false)

  const [delimiterKey, setDelimiterKey] = createSignal<DelimiterKey>(/\.tsv$/i.test(props.file.name) ? 'tab' : 'auto')
  const [encodingKey, setEncodingKey] = createSignal<EncodingKey>('auto')
  const [hasHeader, setHasHeader] = createSignal(true)
  const [emptyIsNull, setEmptyIsNull] = createSignal(true)
  const [detectTypes, setDetectTypes] = createSignal(true)

  const tables = createMemo(() => {
    store.version()
    return database.table_info.filter(t => t.type === 'table')
  })
  const [mode, setMode] = createSignal<'new' | 'existing'>('new')
  const [newName, setNewName] = createSignal(props.file.name.replace(/\.[^.]*$/, '') || 'imported')
  const [existingTable, setExistingTable] = createSignal('')
  createEffect(() => {
    // 既存テーブルが無ければ「新規」のみ、選択中のテーブルが消えていれば先頭に戻す
    const list = tables()
    if (list.length === 0) setMode('new')
    if (!list.some(t => t.name === existingTable())) setExistingTable(list[0]?.name ?? '')
  })

  onMount(async () => {
    try {
      setBytes(new Uint8Array(await props.file.arrayBuffer()))
    } catch (err) {
      setLoadError(`ファイルを読み込めませんでした。${err}`)
    }
  })

  const decoded = createMemo(() => {
    const b = bytes()
    return b ? decodeBytes(b, encodingKey()) : null
  })
  const delimiter = createMemo(() => {
    const d = decoded()
    if (!d) return ','
    const key = delimiterKey()
    return key === 'auto' ? detectDelimiter(d.text) : DELIMITERS[key]
  })
  // プレビュー用に、先頭の数行だけ読む（全体の読み込みは取り込み時）
  const preview = createMemo(() => {
    const d = decoded()
    return d ? parseCsv(d.text, { delimiter: delimiter(), maxRows: PREVIEW_ROWS + 1 }) : []
  })
  const columnCount = createMemo(() => preview().reduce((max, row) => Math.max(max, row.length), 0))
  const headerRow = createMemo(() => (hasHeader() ? (preview()[0] ?? []) : []))
  const bodyRows = createMemo(() => (hasHeader() ? preview().slice(1) : preview()).slice(0, PREVIEW_ROWS))
  const columnNames = createMemo(() => makeColumnNames(headerRow(), columnCount()))

  // 既存テーブルへ入れるときの、CSV の列 → テーブルの列 の対応（'' は取り込まない）。
  // 見出しがあれば列名（大文字小文字は無視）で合わせ、1 つも合わなければ並び順で合わせる
  const targetFields = createMemo(() => tables().find(t => t.name === existingTable())?.fields ?? [])
  const autoMapping = createMemo<string[]>(() => {
    const fields = targetFields()
    const count = columnCount()
    const byName = new Map(fields.map(f => [f.name.toLowerCase(), f.name]))
    if (hasHeader()) {
      const matched = Array.from({ length: count }, (_, i) => byName.get((headerRow()[i] ?? '').trim().toLowerCase()) ?? '')
      if (matched.some(m => m !== '')) return matched
    }
    return Array.from({ length: count }, (_, i) => fields[i]?.name ?? '')
  })
  const [override, setOverride] = createSignal<string[] | null>(null)
  createEffect(on([existingTable, hasHeader, delimiter, encodingKey], () => setOverride(null), { defer: true }))
  const mapping = () => override() ?? autoMapping()
  const setMapping = (index: number, target: string) => {
    const next = [...mapping()]
    next[index] = target
    setOverride(next)
  }

  const doImport = async () => {
    const d = decoded()
    if (!d || !database.db) return
    setBusy(true)
    // 「…」の表示が出てから重い処理に入る
    await new Promise(resolve => setTimeout(resolve, 0))
    try {
      const all = parseCsv(d.text, { delimiter: delimiter() })
      const header = hasHeader() ? (all[0] ?? []) : []
      const data = hasHeader() ? all.slice(1) : all
      if (data.length === 0) {
        message.error('取り込むデータ行がありません。')
        return
      }
      const count = all.reduce((max, row) => Math.max(max, row.length), 0)

      let table: string
      let result: number
      if (mode() === 'new') {
        table = newName().trim()
        if (!table) {
          message.error('テーブル名を入力してください。')
          return
        }
        if (database.table_info.some(t => t.name.toLowerCase() === table.toLowerCase())) {
          message.error(`テーブル ${table} は既にあります。「既存のテーブルへ追加」を選ぶか、別の名前にしてください。`)
          return
        }
        const names = makeColumnNames(header, count)
        const types = detectTypes() ? inferTypes(data, count, emptyIsNull()) : names.map(() => 'TEXT' as const)
        result = database.importRows({
          table,
          create: names.map((name, i) => ({ name, type: types[i] })),
          columns: names,
          rows: data,
          emptyIsNull: emptyIsNull(),
        })
      } else {
        table = existingTable()
        const map = mapping()
        const columns = Array.from({ length: count }, (_, i) => map[i] || null)
        const used = columns.filter((c): c is string => c !== null)
        if (used.length === 0) {
          message.error('取り込む列が 1 つも選ばれていません。')
          return
        }
        const dup = used.find((c, i) => used.indexOf(c) !== i)
        if (dup) {
          message.error(`列 ${dup} に、複数の CSV の列が割り当てられています。`)
          return
        }
        result = database.importRows({ table, columns, rows: data, emptyIsNull: emptyIsNull() })
      }
      store.notify()
      message.success(`${result} 行を ${table} に取り込みました。ファイルへ残すには Save してください。`)
      props.onImported?.(table, result)
      props.onClose()
    } catch (err) {
      // 失敗したときは全体をロールバック済み（何も取り込まれていない）
      message.error(`取り込みに失敗しました。${err instanceof Error ? err.message : err}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="CSV / TSV のインポート" open={true} width="760px" okText="取り込み" cancelText="キャンセル" confirmLoading={busy()} okDisabled={!decoded() || preview().length === 0} onOk={() => void doImport()} onCancel={props.onClose}>
      <div class="import-dlg">
        <div class="import-file">
          {props.file.name} <span class="import-muted">({formatSize(props.file.size)})</span>
        </div>
        <Show when={loadError()}>
          <div class="import-error">{loadError()}</div>
        </Show>

        <div class="import-grid">
          <label>区切り文字</label>
          <div>
            <select class="import-select" value={delimiterKey()} onChange={e => setDelimiterKey(e.currentTarget.value as DelimiterKey)}>
              <For each={DELIMITER_OPTIONS}>{o => <option value={o.key}>{o.label}</option>}</For>
            </select>
            <Show when={delimiterKey() === 'auto' && decoded()}>
              <span class="import-muted"> → {delimiterName(delimiter())}</span>
            </Show>
          </div>

          <label>文字コード</label>
          <div>
            <select class="import-select" value={encodingKey()} onChange={e => setEncodingKey(e.currentTarget.value as EncodingKey)}>
              <For each={ENCODING_OPTIONS}>{o => <option value={o.key}>{o.label}</option>}</For>
            </select>
            <Show when={encodingKey() === 'auto' && decoded()}>
              <span class="import-muted"> → {decoded()!.encoding}</span>
            </Show>
          </div>

          <label>オプション</label>
          <div class="import-checks">
            <label>
              <input type="checkbox" checked={hasHeader()} onChange={e => setHasHeader(e.currentTarget.checked)} /> 1 行目は見出し（列名）
            </label>
            <label>
              <input type="checkbox" checked={emptyIsNull()} onChange={e => setEmptyIsNull(e.currentTarget.checked)} /> 空欄を NULL として取り込む
            </label>
          </div>

          <label>取り込み先</label>
          <div class="import-target">
            <label>
              <input type="radio" name="import-mode" checked={mode() === 'new'} onChange={() => setMode('new')} /> 新しいテーブルを作る
            </label>
            <Show when={mode() === 'new'}>
              <div class="import-indent">
                <input class="ui-input import-name" value={newName()} onInput={e => setNewName(e.currentTarget.value)} placeholder="テーブル名" />
                <label>
                  <input type="checkbox" checked={detectTypes()} onChange={e => setDetectTypes(e.currentTarget.checked)} /> 列の型（INTEGER / REAL / TEXT）を全行から推定する
                </label>
              </div>
            </Show>
            <label classList={{ 'import-disabled': tables().length === 0 }}>
              <input type="radio" name="import-mode" disabled={tables().length === 0} checked={mode() === 'existing'} onChange={() => setMode('existing')} /> 既存のテーブルへ追加する
            </label>
            <Show when={mode() === 'existing'}>
              <div class="import-indent">
                <select class="import-select" value={existingTable()} onChange={e => setExistingTable(e.currentTarget.value)}>
                  <For each={tables()}>{t => <option value={t.name}>{t.name}</option>}</For>
                </select>
              </div>
            </Show>
          </div>
        </div>

        <div class="import-preview-title">
          プレビュー <span class="import-muted">（先頭 {bodyRows().length} 行{mode() === 'existing' ? '。列ごとに取り込み先を選べます' : ''}）</span>
        </div>
        <div class="import-preview">
          <Show when={decoded()} fallback={<div class="import-muted import-pad">読み込み中…</div>}>
            <Show when={preview().length > 0} fallback={<div class="import-muted import-pad">データがありません。</div>}>
              <table>
                <thead>
                  <Show when={mode() === 'existing'}>
                    <tr class="import-map-row">
                      <For each={columnNames()}>
                        {(_, i) => (
                          <th>
                            <select class="import-select import-map" value={mapping()[i()] ?? ''} onChange={e => setMapping(i(), e.currentTarget.value)}>
                              <option value="">（取り込まない）</option>
                              <For each={targetFields()}>{f => <option value={f.name}>{f.name}</option>}</For>
                            </select>
                          </th>
                        )}
                      </For>
                    </tr>
                  </Show>
                  <tr>
                    <For each={columnNames()}>{name => <th>{name}</th>}</For>
                  </tr>
                </thead>
                <tbody>
                  <For each={bodyRows()}>
                    {row => (
                      <tr>
                        <For each={columnNames()}>{(_, i) => <td classList={{ 'import-null': row[i()] === undefined || (emptyIsNull() && row[i()] === '') }}>{row[i()] ?? ''}</td>}</For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </Show>
        </div>
        <div class="import-note">取り込みは 1 回のトランザクションで行います。1 行でもエラーになると、全体が取り消されます。</div>
      </div>
    </Modal>
  )
}
