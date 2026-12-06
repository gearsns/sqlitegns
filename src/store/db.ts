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
