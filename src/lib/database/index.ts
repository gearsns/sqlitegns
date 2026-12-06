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
}

export interface TableInfo {
  name: string
  type: string
  fields: FieldInfo[]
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
              if (fitem.type == 'INTEGER') {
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
        this.table_info.push({ name: tname, type: titem['type'] as string, fields: fields_info })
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

    const get_sql_value = (type: string, value: unknown, nullable: boolean) => {
      const isNull = value === null || value === undefined
      switch (type) {
        case 'INTEGER':
        case 'REAL':
        case 'BLOB':
          if (isNull) return nullable ? 'null' : '1'
          return `${value}`
        default:
          // TEXT / NUMERIC / NONE / その他
          if (isNull) return nullable ? 'null' : "''"
          return escapeText(value)
      }
    }
    const key_conditions = (keys: Record<string, unknown>) =>
      Object.keys(keys).map(name => {
        const column = columns_map[name]
        return `${quoteIdentifier(name)}=${get_sql_value(column.type, keys[name], !column.notnull)}`
      })

    const create_insert_sql = (item: BatchItem) => {
      const item_data = item.data ?? {}
      const field_list: string[] = []
      const value_list: string[] = []
      for (const c of columns) {
        if (!c.isAutoincrement) {
          field_list.push(quoteIdentifier(c.name))
          value_list.push(get_sql_value(c.type, item_data[c.name], !c.notnull))
        }
      }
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
          value_list.push(`${quoteIdentifier(column_name)}=${get_sql_value(column.type, item_data[column_name], !column.notnull)}`)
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
