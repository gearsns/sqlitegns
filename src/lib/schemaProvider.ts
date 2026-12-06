import type { Provider } from '../components/sql-editor'
import type Database from './database'

/** 開いている SQLite の内容（テーブル・ビュー・カラム）を、SQL エディタの補完用 Provider として渡す */
export function databaseProvider(database: Database): Provider {
  return {
    async tables() {
      return database.table_info.map(table => ({ name: table.name, detail: table.type }))
    },
    async columns(tableName) {
      const table = database.table_info.find(t => t.name.toLowerCase() === tableName.toLowerCase())
      return (table?.fields ?? []).map(field => ({ name: field.name, type: field.type }))
    },
  }
}
