import type { CellValue } from '../components/CanvasTableGrid'

/** sql.js の値（number / string / null / Uint8Array）をグリッドのセル値にする */
export function toCellValue(value: unknown): CellValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string') return value
  if (value instanceof Uint8Array) return `[BLOB ${value.length} bytes]`
  if (typeof value === 'bigint') return value.toString()
  return String(value)
}

/**
 * 結果表のセルが BLOB だったかを覚えておくためのキー（0 始まりの行・列）。
 * グリッドの値は BLOB を文字列 `[BLOB n bytes]` にしてしまうので、BLOB かどうかは値ではなく位置で判断する
 * （TEXT 列に本当に `[BLOB 3 bytes]` という文字列が入っていても、BLOB と取り違えないため）。
 */
export const blobKey = (row: number, col: number) => `${row}:${col}`

/** 1 行ぶんの生の値から、BLOB だった列番号を blobCells に記録する。row はその行の（0 始まりの）行番号 */
export function recordBlobCells(blobCells: Set<string>, row: number, raw: unknown[]): void {
  raw.forEach((value, col) => {
    if (value instanceof Uint8Array) blobCells.add(blobKey(row, col))
  })
}

/** toCellValue が BLOB の代わりに作る表示用の文字列（`[BLOB 12 bytes]`）そのものか。貼り付けで BLOB 列に書き込まれるのを防ぐのに使う */
export const isBlobPlaceholderText = (value: unknown): boolean => typeof value === 'string' && /^\[BLOB \d+ bytes\]$/.test(value)

/** null と undefined を同一視した等価判定。"5" と 5 も同じ値として扱う（TEXT 列に数字を入力したとき用） */
export function sameValue(a: unknown, b: unknown): boolean {
  const an = a === null || a === undefined
  const bn = b === null || b === undefined
  if (an || bn) return an && bn
  return String(a) === String(b)
}

/** 全角などの幅広い文字は 2 文字分として、列の表示幅(px)を見積もる */
export function estimateColWidths(headers: string[], rows: CellValue[][], opts?: { sample?: number; min?: number; max?: number; charWidth?: number }): number[] {
  const sample = opts?.sample ?? 200
  const min = opts?.min ?? 56
  const max = opts?.max ?? 420
  const charWidth = opts?.charWidth ?? 7
  const textWidth = (s: string) => {
    let w = 0
    for (const ch of s) w += (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1
    return w
  }
  return headers.map((header, col) => {
    let w = textWidth(header)
    const n = Math.min(rows.length, sample)
    for (let r = 0; r < n; r++) {
      const v = rows[r][col]
      if (v === null || v === undefined) continue
      const s = String(v)
      w = Math.max(w, textWidth(s.length > 80 ? s.slice(0, 80) : s))
    }
    return Math.max(min, Math.min(max, Math.ceil(w * charWidth) + 20))
  })
}
