import type { Database as SqlDatabase } from 'sql.js'

/** DB のサイズの内訳（PRAGMA page_count / page_size / freelist_count から求める） */
export interface DbSizeInfo {
  pageSize: number
  pageCount: number
  /** 削除などで空いたまま残っているページ数 */
  freePages: number
  /** DB 全体のバイト数（pageSize × pageCount） */
  bytes: number
  /** VACUUM で減らせる見込みのバイト数（空きページ分。実際は多少前後する） */
  reclaimableBytes: number
}

const pragmaNumber = (db: SqlDatabase, name: string): number => Number(db.exec(`PRAGMA ${name}`)[0]?.values[0]?.[0] ?? 0)

/**
 * いまの DB のサイズを調べる。
 * 注意: sql.js の `export()` は DB を閉じて開き直し、PRAGMA が初期値に戻るので、サイズ測定には使わない。
 */
export function sizeInfo(db: SqlDatabase): DbSizeInfo {
  const pageSize = pragmaNumber(db, 'page_size')
  const pageCount = pragmaNumber(db, 'page_count')
  const freePages = pragmaNumber(db, 'freelist_count')
  return { pageSize, pageCount, freePages, bytes: pageSize * pageCount, reclaimableBytes: pageSize * freePages }
}

/**
 * VACUUM を実行して、前後のサイズを返す。
 * VACUUM はトランザクションの中では実行できない（`cannot VACUUM from within a transaction`）ので、失敗したら例外のまま投げる。
 */
export function vacuum(db: SqlDatabase): { before: DbSizeInfo; after: DbSizeInfo } {
  const before = sizeInfo(db)
  db.exec('VACUUM')
  return { before, after: sizeInfo(db) }
}

/** 1536 → "1.5 KB" のように、人が読みやすいサイズ表記にする */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`
}
