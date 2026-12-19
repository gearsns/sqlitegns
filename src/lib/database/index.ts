import initSqlJs, { type Database as SqlDatabase, type QueryExecResult, type Statement } from 'sql.js'
// Vite が wasm を静的アセットとして配信し、その URL を返す（CRA 版の file-loader 相当）
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url'

export interface FieldInfo {
  cid: number
  name: string
  type: string
  notnull: number
  dflt_value: unknown
  pk: number
  isAutoincrement?: boolean
  /** 主キーのないテーブルの行を特定するために補う、ROWID の疑似列（Edit 画面が作る） */
  isRowid?: boolean
}

export interface TableInfo {
  name: string
  type: string
  fields: FieldInfo[]
  /**
   * 主キーが無く、ROWID で行を特定できるテーブルのときだけ入る、ROWID の列名（rowid / _rowid_ / oid のうち、実在の列名とぶつからないもの）。
   * 主キーのあるテーブル・WITHOUT ROWID・ビューでは undefined
   */
  rowid?: string
}

/** batchExecute に渡す変更 1 件分 */
export interface BatchItem {
  type: 'insert' | 'update' | 'delete'
  /** 更新・削除の対象を特定する主キー（列名 → 値） */
  keys?: Record<string, unknown>
  /** 挿入・更新する値（列名 → 値） */
  data?: Record<string, unknown>
  /** エラー表示用の行番号（1 始まり） */
  rowIndex: number
  SQL?: string
}

export interface BatchError {
  ROW: number
  SQL: string
  ERROR: unknown
}

/** importRows に渡す、取り込み先の指定 */
export interface ImportRowsOptions {
  table: string
  /** 指定すると、このテーブルを新しく作ってから取り込む（既存のテーブルへ入れるときは省略） */
  create?: { name: string; type: string }[]
  /** 取り込み先の列名。rows の列番号と同じ並びで、取り込まない列は null */
  columns: (string | null)[]
  rows: string[][]
  /** true なら、空欄（空文字）を NULL として書く */
  emptyIsNull: boolean
  /** 何行目まで進んだか（呼び出し側の進捗表示用）。UI を止めないよう、一定の行数ごとに呼ぶ */
  onProgress?: (done: number) => void
}

const arrayToHash = (header: string[], data: unknown[]) => {
  const item: Record<string, any> = {}
  const n = Math.min(header.length, data.length)
  for (let i = 0; i < n; ++i) {
    item[header[i]] = data[i]
  }
  return item
}

/** File System Access API（ファイルを直接開いて上書き保存できる）が使えるブラウザか */
export const canOpenPicker = () => 'showOpenFilePicker' in window
export const canSavePicker = () => 'showSaveFilePicker' in window

import { quoteIdentifier } from '../sqlText'
import { sizeInfo, vacuum, type DbSizeInfo } from '../vacuum'

const asBytes = (data: Uint8Array) => data as Uint8Array<ArrayBuffer>

const escapeText = (value: unknown) => `'${String(value).replace(/'/g, "''")}'`

export default class Database {
  db: SqlDatabase | null = null
  file: File | null = null
  fileHandle: FileSystemFileHandle | null = null
  table_info: TableInfo[] = []

  /** 「保存済み」とみなす時点の目印（markClean で記録する） */
  private cleanSignature: string | null = null
  /** 目印では見分けられない変更（VACUUM など）があったとき true */
  private forcedDirty = false

  private async loadSql() {
    return initSqlJs({ locateFile: () => sqlWasmUrl })
  }

  /**
   * 変更の有無を見分ける目印。行の変更数（total_changes）とスキーマ版（schema_version）を並べたもの。
   * 行の INSERT / UPDATE / DELETE と、テーブルなどの定義の変更（DDL）のどちらでも値が変わる。
   * 内容そのもの（export）を比べないのは、sql.js の export() が接続を開き直してしまい、開いているトランザクションに触るため。
   * 注意: ROLLBACK した変更も total_changes には数えられるので、取り消した後でも「変更あり」と判断することがある（安全側の誤判定）。
   */
  private signature(): string | null {
    if (!this.db) return null
    const changes = this.db.exec('SELECT total_changes()')[0]?.values[0]?.[0]
    const schema = this.db.exec('PRAGMA schema_version')[0]?.values[0]?.[0]
    return `${changes}:${schema}`
  }

  /** いまの状態を「保存済み」として記録する（作成・オープン・保存の直後に呼ぶ） */
  private markClean() {
    this.forcedDirty = false
    this.cleanSignature = this.signature()
  }

  /** 最後に作成 / オープン / 保存してから、メモリ上の DB に変更があるか */
  get isDirty(): boolean {
    if (!this.db) return false
    return this.forcedDirty || this.signature() !== this.cleanSignature
  }

  async create() {
    this.close()
    const SQL = await this.loadSql()
    this.db = new SQL.Database()
    this.table_info = []
    this.file = null
    this.fileHandle = null
    this.markClean()
    return this.db
  }

  refresh() {
    this.table_info = []
    if (!this.db) return
    for (const tret of this.db.exec("SELECT name, type FROM sqlite_master WHERE type in ('table','view') ORDER BY type, name")) {
      for (const trec of tret.values) {
        const titem = arrayToHash(tret.columns, trec)
        const tname = titem['name'] as string
        const fields_info: FieldInfo[] = []
        // 壊れたビュー（消えた列を参照している等）があっても、一覧全体は読めるようにする
        let finfo: QueryExecResult[] = []
        try {
          finfo = this.db.exec(`PRAGMA TABLE_INFO(${escapeText(tname)})`)
        } catch {
          // このテーブル / ビューの列は取れない
        }
        for (const fret of finfo) {
          let int_pk_num = 0
          for (const frec of fret.values) {
            const fitem = arrayToHash(fret.columns, frec) as FieldInfo
            fields_info.push(fitem)
            if (fitem.pk == 1) {
              if (String(fitem.type).toUpperCase() == 'INTEGER') {
                ++int_pk_num
              } else {
                int_pk_num += 100
              }
            }
          }
          // AUTOINCREMENT かどうかを確認
          if (int_pk_num == 1) {
            for (const _ of this.db.exec(`SELECT 1 AS isAutoincrement FROM sqlite_master WHERE tbl_name=${escapeText(tname)} AND sql LIKE '% AUTOINCREMENT%'`)) {
              for (const field of fields_info) {
                if (field.pk == 1) {
                  field.isAutoincrement = true
                }
              }
            }
          }
        }
        // 主キーが無いテーブルは、ROWID を行の識別に使う（WITHOUT ROWID・ビューには rowid が無いので、実際に問い合わせて確かめる）
        let rowid: string | undefined
        if (titem['type'] === 'table' && !fields_info.some(f => f.pk > 0)) {
          const used = new Set(fields_info.map(f => f.name.toLowerCase()))
          for (const candidate of ['rowid', '_rowid_', 'oid']) {
            if (used.has(candidate)) continue // 同名の列があると、そちらが優先されてしまう
            try {
              this.db.prepare(`SELECT ${candidate} FROM ${quoteIdentifier(tname)} LIMIT 0`).free()
              rowid = candidate
              break
            } catch {
              // この名前は使えない
            }
          }
        }
        this.table_info.push({ name: tname, type: titem['type'] as string, fields: fields_info, rowid })
      }
    }
  }

  /**
   * ファイルを開く。
   *  - 引数なし: ファイルピッカー（未対応ブラウザでは <input type=file>）で選ぶ
   *  - FileSystemFileHandle: 保存済みのハンドルから開く（書き込み権限を求める）
   *  - File: ドラッグ＆ドロップなどで渡されたファイルを開く（ハンドルが無いので上書き保存はできず、ダウンロードになる）
   * 読み込みに失敗しても、いま開いている DB は閉じない（読み込めてから入れ替える）。
   */
  async open(source?: FileSystemFileHandle | File | null) {
    let handle: FileSystemFileHandle | null = null
    let file: File
    if (source instanceof File) {
      file = source
    } else if (canOpenPicker()) {
      if (source) {
        handle = source
        // すでにユーザーの許可が得られているかをチェック
        let permission = await handle.queryPermission({ mode: 'readwrite' })
        if (permission !== 'granted') {
          // 許可が得られていなければ、許可を求める（ダイアログが出る）
          permission = await handle.requestPermission({ mode: 'readwrite' })
          if (permission !== 'granted') {
            throw new Error('Please allow the storage access permission request.')
          }
        }
      } else {
        ;[handle] = await window.showOpenFilePicker({
          types: [
            {
              description: 'Sqlite file',
              accept: { 'application/octet-binary': ['.db', '.sqlte'] },
            },
          ],
        })
      }
      file = await handle.getFile()
    } else {
      file = await new Promise<File>((resolve, reject) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.onchange = () => (input.files?.[0] ? resolve(input.files[0]) : reject(new DOMException('No file selected', 'AbortError')))
        input.oncancel = () => reject(new DOMException('No file selected', 'AbortError'))
        input.click()
      })
    }
    const arrayBuffer = await file.arrayBuffer()
    const SQL = await this.loadSql()
    const db = new SQL.Database(new Uint8Array(arrayBuffer))
    this.close()
    this.db = db
    this.file = file
    this.fileHandle = handle
    this.refresh()
    this.markClean()
  }

  async save() {
    if (!this.db) return
    if (canSavePicker()) {
      if (!this.fileHandle) {
        await this.saveAs()
        return
      }
      const checked = await this.fileHandle.requestPermission({ mode: 'readwrite' })
      if (checked === 'granted') {
        const writer = await this.fileHandle.createWritable()
        await writer.truncate(0)
        await writer.write(asBytes(this.db.export()))
        await writer.close()
        // export() は接続を開き直すので、書き終えたあとの状態を「保存済み」にする
        this.markClean()
      }
    } else {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([asBytes(this.db.export())], { type: 'application/octet-binary' }))
      a.download = this.file ? this.file.name : 'sqlite.db'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      this.markClean()
    }
  }

  async saveAs() {
    if (!this.db) return
    this.fileHandle = await window.showSaveFilePicker({
      types: [
        {
          description: 'Sqlite file',
          accept: { 'application/octet-binary': ['.db'] },
        },
      ],
    })
    const writer = await this.fileHandle.createWritable()
    await writer.truncate(0)
    await writer.write(asBytes(this.db.export()))
    await writer.close()
    this.markClean()
  }

  exec(sql: string): QueryExecResult[] {
    return this.db!.exec(sql)
  }

  prepare(sql: string): Statement {
    return this.db!.prepare(sql)
  }

  fields(tableName: string): FieldInfo[] {
    for (const table of this.table_info) {
      if (table.name == tableName) {
        return table.fields
      }
    }
    return []
  }

  get tableInfo() {
    return this.table_info
  }

  /** 挿入・更新・削除をまとめて 1 トランザクションで実行する。エラーがあれば全体をロールバックして、そのエラー一覧を返す */
  batchExecute(tableName: string, data: BatchItem[]): BatchError[] {
    const columns = this.fields(tableName)
    const columns_map: Record<string, FieldInfo> = {}
    for (const c of columns) {
      columns_map[c.name] = c
    }

    // ROWID で行を特定するテーブルなら、その列名も更新・削除のキーとして使えるようにする
    const rowid = this.table_info.find(t => t.name === tableName)?.rowid
    if (rowid) {
      columns_map[rowid] = { cid: -1, name: rowid, type: 'INTEGER', notnull: 1, dflt_value: null, pk: 1, isRowid: true }
    }

    // 値を SQL のリテラルにする。NULL は常に null（NOT NULL 列でも勝手に別の値へ置き換えず、SQLite のエラーにする）。
    // 空文字 '' は '' のまま。数値型の列でも、数値として読めない文字列は文字列として書く（SQL を壊さないため）
    const get_sql_value = (type: string, value: unknown) => {
      if (value === null || value === undefined) return 'null'
      const numericColumn = /INT|REAL|FLOA|DOUB/i.test(type)
      if (numericColumn && typeof value === 'number' && Number.isFinite(value)) return String(value)
      const text = String(value)
      if (numericColumn && /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(text.trim())) return text.trim()
      return escapeText(text)
    }
    const key_conditions = (keys: Record<string, unknown>) =>
      Object.keys(keys).map(name => {
        const column = columns_map[name]
        const value = keys[name]
        // NULL は「= null」では一致しないので IS を使う
        if (value === null || value === undefined) return `${quoteIdentifier(name)} is null`
        return `${quoteIdentifier(name)}=${get_sql_value(column.type, value)}`
      })

    const create_insert_sql = (item: BatchItem) => {
      const item_data = item.data ?? {}
      const field_list: string[] = []
      const value_list: string[] = []
      for (const c of columns) {
        if (c.isAutoincrement) continue
        const value = item_data[c.name]
        // 未入力の NOT NULL 列に DEFAULT があるなら、列ごと省いて DEFAULT を使わせる
        if ((value === null || value === undefined) && c.notnull && c.dflt_value !== null && c.dflt_value !== undefined) continue
        field_list.push(quoteIdentifier(c.name))
        value_list.push(get_sql_value(c.type, value))
      }
      if (field_list.length === 0) return `insert into ${quoteIdentifier(tableName)} default values`
      return `insert into ${quoteIdentifier(tableName)} (${field_list.join(',')}) values (${value_list.join(',')})`
    }
    const create_update_sql = (item: BatchItem) => {
      const item_data = item.data ?? {}
      const item_keys = item.keys ?? {}
      if (Object.keys(item_keys).length == 0) return ''
      const value_list: string[] = []
      for (const column_name of Object.keys(item_data)) {
        const column = columns_map[column_name]
        if (!column.isAutoincrement) {
          value_list.push(`${quoteIdentifier(column_name)}=${get_sql_value(column.type, item_data[column_name])}`)
        }
      }
      return `update ${quoteIdentifier(tableName)} set ${value_list.join(',')} where ${key_conditions(item_keys).join(' and ')}`
    }
    const create_delete_sql = (item: BatchItem) => {
      const item_keys = item.keys ?? {}
      if (Object.keys(item_keys).length == 0) return ''
      return `delete from ${quoteIdentifier(tableName)} where ${key_conditions(item_keys).join(' and ')}`
    }

    for (const item of data) {
      switch (item.type) {
        case 'insert':
          item.SQL = create_insert_sql(item)
          break
        case 'update':
          item.SQL = create_update_sql(item)
          break
        case 'delete':
          item.SQL = create_delete_sql(item)
          break
      }
    }

    this.exec('BEGIN TRANSACTION')
    const error_list: BatchError[] = []
    for (const item of data) {
      if (item.SQL && item.SQL.length > 0) {
        try {
          this.exec(item.SQL)
        } catch (e) {
          error_list.push({ ROW: item.rowIndex, SQL: item.SQL, ERROR: e })
        }
      }
    }
    this.exec(error_list.length == 0 ? 'commit' : 'rollback')
    return error_list
  }

  /**
   * 文字列の行をまとめてテーブルへ取り込む（CSV / TSV の取り込み用）。
   * 新規テーブルの作成から挿入までを 1 トランザクションで行い、1 行でも失敗したら全体をロールバックする（失敗した行番号つきで例外にする）。
   * 値は文字列のまま bind する。数値型の列なら SQLite の型親和性で数値になる。
   * 戻り値は挿入した行数。終わったら table_info を作り直す。
   */
  importRows(options: ImportRowsOptions): number {
    if (!this.db) throw new Error('file open')
    const { table, create, columns, rows, emptyIsNull, onProgress } = options
    const targets = columns.map((name, index) => ({ name, index })).filter((c): c is { name: string; index: number } => c.name !== null)
    if (targets.length === 0) throw new Error('No columns to import.')

    const insertSql = `INSERT INTO ${quoteIdentifier(table)} (${targets.map(t => quoteIdentifier(t.name)).join(',')}) VALUES (${targets.map(() => '?').join(',')})`
    this.db.run('BEGIN')
    let stmt: Statement | null = null
    let rowNumber = 0
    try {
      if (create) {
        this.db.run(`CREATE TABLE ${quoteIdentifier(table)} (${create.map(c => `${quoteIdentifier(c.name)} ${c.type}`).join(', ')})`)
      }
      stmt = this.db.prepare(insertSql)
      const values: (string | null)[] = new Array(targets.length)
      for (let r = 0; r < rows.length; r++) {
        rowNumber = r + 1
        const row = rows[r]
        for (let t = 0; t < targets.length; t++) {
          const v = row[targets[t].index]
          values[t] = v === undefined || (emptyIsNull && v === '') ? null : v
        }
        stmt.run(values)
        if (onProgress && rowNumber % 5000 === 0) onProgress(rowNumber)
      }
      stmt.free()
      stmt = null
      this.db.run('COMMIT')
    } catch (e) {
      stmt?.free()
      try {
        this.db.run('ROLLBACK')
      } catch {
        // BEGIN の前に失敗した場合など、ロールバックするものが無い
      }
      const detail = e instanceof Error ? e.message : String(e)
      throw new Error(rowNumber > 0 ? `Row ${rowNumber}: ${detail}` : detail)
    }
    this.refresh()
    return rows.length
  }

  /** いまの DB のサイズ（ページ数・空きページ数など） */
  sizeInfo(): DbSizeInfo {
    if (!this.db) throw new Error('file open')
    return sizeInfo(this.db)
  }

  /**
   * VACUUM を実行して、空きページを詰める（メモリ上の DB が小さくなる。ファイルへは Save したときに反映される）。
   * テーブル・列の定義は変わらないので table_info は作り直さない。
   * 主キーの無いテーブルの ROWID は振り直されることがある（呼び出し側で、開いている Edit タブについて注意する）。
   */
  vacuum(): { before: DbSizeInfo; after: DbSizeInfo } {
    if (!this.db) throw new Error('file open')
    const result = vacuum(this.db)
    // VACUUM は行数もスキーマ版も変えないが、ファイルとは内容が変わるので「変更あり」にする
    this.forcedDirty = true
    return result
  }

  close() {
    this.table_info = []
    this.fileHandle = null
    if (this.db) {
      this.db.close()
    }
    this.db = null
  }
}
