import { sqlitegns_memo_db, type MemoRecord } from '../store/db'
import { message } from '../components/ui/toast'

/** SQL をメモに保存する。空の SQL は保存しない。保存できたら true */
export async function saveMemo(sql: string, dbName?: string): Promise<boolean> {
  const text = sql.trim()
  if (text.length === 0) {
    message.info('SQL is empty')
    return false
  }
  try {
    const record: MemoRecord = { sql: text, note: '', dbName, createdAt: Date.now() }
    await sqlitegns_memo_db.memos.add(record)
    message.success('Saved to Memo')
    return true
  } catch (error) {
    message.error(`Memo save failed. ${error}`)
    return false
  }
}

export async function updateMemoNote(id: number, note: string): Promise<void> {
  try {
    await sqlitegns_memo_db.memos.update(id, { note })
  } catch (error) {
    message.error(`Memo update failed. ${error}`)
  }
}

export async function deleteMemo(id: number): Promise<void> {
  try {
    await sqlitegns_memo_db.memos.delete(id)
  } catch (error) {
    message.error(`Memo delete failed. ${error}`)
  }
}

/** SQL の無い、自由記載のメモを保存する（sql が空のレコード）。保存できたら true */
export async function saveTextMemo(note: string): Promise<boolean> {
  if (note.trim().length === 0) return false
  try {
    await sqlitegns_memo_db.memos.add({ sql: '', note, createdAt: Date.now() })
    message.success('Saved to Memo')
    return true
  } catch (error) {
    message.error(`Memo save failed. ${error}`)
    return false
  }
}

/** "2026-12-07 09:05" 形式（ローカル時刻） */
export function formatMemoTime(timestamp: number): string {
  const d = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
