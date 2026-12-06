import { createSignal, For, Match, onCleanup, onMount, Switch } from 'solid-js'
import { CanvasTableGrid, type CellValue } from '../../../components/CanvasTableGrid'
import { SqlEditor, insertAroundSelection, type SqlEditorInstance } from '../../../components/sql-editor/SqlEditor'
import { Splitter } from '../../../components/ui/Splitter'
import { SqlCode } from '../../../components/SqlCode'
import { Icon } from '../../../components/ui/Icon'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import { canSavePicker } from '../../../lib/database'
import { databaseProvider } from '../../../lib/schemaProvider'
import { estimateColWidths, toCellValue } from '../../../lib/cells'
import { GRID_ROW_HEIGHT, GRID_SCROLLBAR, GRID_THEME, rowHeaderWidth } from '../../../lib/gridTheme'
import { parseComment, rowsLabel, splitSql, statementVerb } from '../../../lib/sqlText'

type QueryResult =
  | { kind: 'comment'; text: string }
  | { kind: 'done'; sql: string; text: string }
  | { kind: 'table'; sql: string; columns: string[]; data: CellValue[][] }
  | { kind: 'error'; sql: string; text: string }

const Divider = (props: { children?: string }) => <div class="ui-divider-h">{props.children ? <span>{props.children}</span> : null}</div>

const EXCEL_TYPES: FilePickerAcceptType[] = [{ description: 'Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }]

/** 結果をそのまま xlsx に書き出す（1 行目が列名） */
async function exportToExcel(columns: string[], data: CellValue[][]) {
  try {
    const ExcelJS = (await import('exceljs')).default
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('SQL')
    sheet.addRows([columns])
    sheet.addRows(data)
    const buffer = await workbook.xlsx.writeBuffer()
    if (canSavePicker()) {
      const handle = await window.showSaveFilePicker({ suggestedName: 'sqlite.xlsx', types: EXCEL_TYPES })
      const writer = await handle.createWritable()
      await writer.truncate(0)
      await writer.write(buffer)
      await writer.close()
      message.success(`Exported to ${handle.name}`)
    } else {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-binary' }))
      a.download = 'sqlite.xlsx'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      message.success('Exported to sqlite.xlsx')
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    message.error(`Error: ${err}`)
  }
}

/** SELECT の結果表。表示専用（読み取り専用）で、行数が少なければ表の高さを縮める */
function ResultGrid(props: { columns: string[]; data: CellValue[][]; maxHeight: number }) {
  const cols = props.columns.length
  const rows = Math.max(1, props.data.length)
  // 0 行のときも 1 行ぶん（空行）を出す
  const data = props.data.length > 0 ? props.data : [Array<CellValue>(cols).fill(null)]
  const wanted = GRID_ROW_HEIGHT * (rows + 1) + GRID_SCROLLBAR + 2
  return (
    <CanvasTableGrid
      options={{
        rows,
        cols,
        data,
        columnHeaderLabel: props.columns,
        colWidths: estimateColWidths(props.columns, data),
        defaultRowHeight: GRID_ROW_HEIGHT,
        headerHeight: GRID_ROW_HEIGHT,
        headerWidth: rowHeaderWidth(rows),
      }}
      readOnly
      theme={GRID_THEME}
      style={{ height: `${Math.min(props.maxHeight, wanted)}px`, 'min-height': '0' }}
    />
  )
}

export default function Query() {
  const store = useStore()
  let editor: SqlEditorInstance | undefined
  let resultsEl!: HTMLDivElement
  const [results, setResults] = createSignal<QueryResult[]>([])
  const [paneHeight, setPaneHeight] = createSignal(400)

  onMount(() => {
    const observer = new ResizeObserver(entries => {
      const h = entries[0].contentRect.height
      if (h > 0) setPaneHeight(h)
    })
    observer.observe(resultsEl)
    onCleanup(() => observer.disconnect())
  })
  // 表 1 つがペインの高さを使い切らないよう、少し余白を残す
  const gridMaxHeight = () => Math.max(120, paneHeight() - 24)

  const provider = () => {
    store.version()
    return databaseProvider(store.database)
  }

  const execQuery = () => {
    if (!editor) return
    const database = store.database
    const sqlArray = splitSql(editor.getValue())

    const out: QueryResult[] = []
    let refreshTable = false
    let maxnum = -1
    let began = false // 最初の SQL 文の前にトランザクションを開始したか（コメント文は数えない）
    const db = database.db

    for (const sql of sqlArray) {
      const tmpSql = sql.trim()
      if (tmpSql.length === 0) continue

      const comment = parseComment(tmpSql)
      if (comment) {
        if (comment.option?.key === 'searchmax') {
          maxnum = parseInt(comment.option.value, 10)
        }
        out.push({ kind: 'comment', text: comment.text })
        continue
      }
      if (!db) {
        out.push({ kind: 'error', sql: tmpSql, text: 'Error!' })
        continue
      }

      try {
        if (!began) {
          // 先頭がコメント文でも、最初の SQL 文の前に必ずトランザクションを開始する
          began = true
          database.exec('begin immediate transaction')
        }
        const stmt = database.prepare(tmpSql)
        const colHeaders = stmt.getColumnNames()
        const data: CellValue[][] = []
        while (stmt.step()) {
          data.push(stmt.get().map(toCellValue))
          if (maxnum > 0 && data.length >= maxnum) {
            break
          }
        }
        stmt.free()
        if (/\s*(ALTER|CREATE|DROP)/i.test(tmpSql)) {
          refreshTable = true
        }
        if (colHeaders.length === 0) {
          if (data.length === 0) {
            const res = database.exec('SELECT CHANGES()')
            let text = ''
            if (res && res.length == 1 && res[0].values && res[0].values.length == 1) {
              text = `${statementVerb(tmpSql)} ${rowsLabel(Number(res[0].values[0][0]))}`
            }
            out.push({ kind: 'done', sql: tmpSql, text })
          }
        } else {
          out.push({ kind: 'table', sql: tmpSql, columns: colHeaders, data })
        }
      } catch (e) {
        try {
          database.exec('rollback')
        } catch {}
        try {
          database.exec('begin immediate transaction')
        } catch {}
        out.push({ kind: 'error', sql: tmpSql, text: String(e) })
      }
    }

    // 実行結果は常に取り消す（確定したいときは COMMIT; を書く）
    if (began) {
      try {
        database.exec('rollback')
      } catch {}
    }
    setResults(out)
    if (refreshTable) {
      /// create, drop, alter
      database.refresh()
      store.notify()
    }
  }

  return (
    <div class="query-root">
      <Splitter
        position="horizontal"
        initialSize="40%"
        primary={
          <div class="query-editor-pane">
            <div class="query-toolbar">
              <button class="ui-btn ui-btn-primary" onClick={execQuery}>
                <Icon name="play" /> Execute
              </button>
              <span class="ui-divider-v" />
              <span class="ui-btn-group">
                <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, '#', ';')}>
                  COMMENT
                </button>
                <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, '#searchmax=', ';')}>
                  MAXNUM
                </button>
                <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, 'COMMIT;')}>
                  COMMIT
                </button>
                <button class="ui-btn" onClick={() => editor && insertAroundSelection(editor, 'ROLLBACK;')}>
                  ROLLBACK
                </button>
              </span>
            </div>
            <div class="query-editor">
              <SqlEditor ref={e => (editor = e)} provider={provider()} onSubmit={execQuery} style={{ width: '100%', height: '100%' }} />
            </div>
          </div>
        }
        secondary={
          <div class="query-results" ref={resultsEl}>
            <For each={results()}>
              {result => (
                <div class="query-result">
                  <Switch>
                    <Match when={result.kind === 'comment' && result}>
                      {r => (
                        <>
                          <Divider />
                          <SqlCode sql={r().text} />
                        </>
                      )}
                    </Match>
                    <Match when={result.kind === 'done' && result}>
                      {r => (
                        <>
                          <Divider>Query</Divider>
                          <SqlCode sql={r().sql} />
                          <Divider>{r().text}</Divider>
                        </>
                      )}
                    </Match>
                    <Match when={result.kind === 'table' && result}>
                      {r => (
                        <>
                          <Divider>Query</Divider>
                          <SqlCode sql={r().sql} />
                          <Divider>Result</Divider>
                          <div class="query-export">
                            <button class="ui-btn ui-btn-ghost" onClick={() => void exportToExcel(r().columns, r().data)}>
                              <Icon name="download" />
                              Excel
                            </button>
                          </div>
                          <ResultGrid columns={r().columns} data={r().data} maxHeight={gridMaxHeight()} />
                        </>
                      )}
                    </Match>
                    <Match when={result.kind === 'error' && result}>
                      {r => (
                        <>
                          <Divider>Query</Divider>
                          <SqlCode sql={r().sql} />
                          <Divider>Result</Divider>
                          <div class="query-error">{r().text}</div>
                        </>
                      )}
                    </Match>
                  </Switch>
                </div>
              )}
            </For>
          </div>
        }
      />
    </div>
  )
}
