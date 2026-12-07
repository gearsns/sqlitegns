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

const asBytes = (data: Uint8Array) => data as Uint8Array<ArrayBuffer>

const escapeText = (value: unknown) => `'${String(value).replace(/'/g, "''")}'`

export default class Database {
  db: SqlDatabase | null = null
  file: File | null = null
  fileHandle: FileSystemFileHandle | null = null
  table_info: TableInfo[] = []

  private async loadSql() {
    return initSqlJs({ locateFile: () => sqlWasmUrl })
  }

  async create() {
    this.close()
    const SQL = await this.loadSql()
    this.db = new SQL.Database()
    this.table_info = []
    this.file = null
    this.fileHandle = null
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
        for (const fret of this.db.exec(`PRAGMA TABLE_INFO(${escapeText(tname)})`)) {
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
      }
    } else {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([asBytes(this.db.export())], { type: 'application/octet-binary' }))
      a.download = this.file ? this.file.name : 'sqlite.db'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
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

  close() {
    this.table_info = []
    this.fileHandle = null
    if (this.db) {
      this.db.close()
    }
    this.db = null
  }
}
