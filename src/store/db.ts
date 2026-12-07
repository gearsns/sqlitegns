import Dexie, { type Table } from 'dexie'

export interface FileHandleRecord {
  name: string
  handle: FileSystemFileHandle
}

export interface StateRecord {
  name: string
  value: any
}

export class SqlitegnsDB extends Dexie {
  filehandles!: Table<FileHandleRecord, string>
  constructor() {
    super('sqlitegns-db')
    this.version(1).stores({
      'sqlitegns-filehandles-store': 'name,handle',
    })
  }
  get store() {
    return this.table<FileHandleRecord, string>('sqlitegns-filehandles-store')
  }
}

export class SqlitegnsStateDB extends Dexie {
  constructor() {
    super('sqlitegns-state-db')
    this.version(1).stores({
      ItemTable: 'name,value',
    })
  }
  get items() {
    return this.table<StateRecord, string>('ItemTable')
  }
}

export const sqlitegns_db = new SqlitegnsDB()
export const sqlitegns_state_db = new SqlitegnsStateDB()

/** クエリメモ（SQL を残しておく場所）。既存の DB のスキーマ変更を避けるため、独立した DB にしている */
export interface MemoRecord {
  id?: number
  sql: string
  /** SQL に添えるメモ書き（空でもよい） */
  note: string
  /** 保存したときに開いていた DB のファイル名（新規作成した DB など、名前が無いときは未設定） */
  dbName?: string
  createdAt: number
}

export class SqlitegnsMemoDB extends Dexie {
  constructor() {
    super('sqlitegns-memo-db')
    this.version(1).stores({
      memos: '++id,createdAt',
    })
  }
  get memos() {
    return this.table<MemoRecord, number>('memos')
  }
}

export const sqlitegns_memo_db = new SqlitegnsMemoDB()
