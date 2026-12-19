// テーブル / DB の差分比較。画面（DiffDialog）から切り離した、計算と SQL 生成だけのモジュール。
//
// 呼び方の約束:
//  - 比較は常に「A → B」の向きで計算する（added = B にだけある行 / removed = A にだけある行）。
//  - 画面で「向きを入れ替える」ときは、再計算せず orient() で added / removed・変更の新旧を入れ替えて見せる。
//  - 差分 SQL は「実行対象（source）を、目標（target）と同じ状態にする」もの。入れ替えたときは source = B になる。

import type Database from './database'
import { quoteIdentifier } from './sqlText'

export type Row = unknown[]

/** 比較できるテーブル 1 つ分の入口。どちらの DB にあるか */
export interface TableEntry {
  /** 表示名（A にあれば A の名前、なければ B の名前） */
  name: string
  /** A / B それぞれでの実際のテーブル名（無ければ undefined） */
  nameA?: string
  nameB?: string
}

export type TableStatus = 'same' | 'diff' | 'onlyA' | 'onlyB' | 'error'

export interface ChangedRow {
  /** A 側の行（共通の列の並び） */
  before: Row
  /** B 側の行 */
  after: Row
  /** 値が違う列の位置（TableDiff.columns の添字） */
  cols: number[]
}

export interface TableDiff {
  name: string
  status: TableStatus
  /** 両方にある列（A の並び）。差分の行はこの並びで持つ */
  columns: string[]
  /** 片方にしか無い列 */
  colsOnlyA: string[]
  colsOnlyB: string[]
  /** 宣言された型が A と B で違う列（「列名: A の型 → B の型」） */
  typeDiffs: string[]
  /** 行を突き合わせたキー列。空なら、全列が一致する行どうしで突き合わせる（変更は検出できず、追加 / 削除のみ） */
  keyCols: string[]
  added: Row[]
  removed: Row[]
  changed: ChangedRow[]
  countA: number
  countB: number
  /** 片方にしかないテーブルのとき、その側の CREATE 文（テーブル + インデックス） */
  createSql: string[]
  error?: string
}

// ---------------------------------------------------------------------------
// 値の比較・整形
// ---------------------------------------------------------------------------

const hex = (bytes: Uint8Array) => {
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

/** 同じ値か（型も含めて厳密に比べる。1 と '1' は別。NULL どうしは同じ） */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  return false
}

/** 行の突き合わせ用に、値を型つきの文字列にする */
function encode(v: unknown): string {
  if (v === null || v === undefined) return 'N'
  if (typeof v === 'number') return 'n' + v
  if (typeof v === 'string') return 's' + v
  if (v instanceof Uint8Array) return 'b' + hex(v)
  return 'x' + String(v)
}

const keyOf = (row: Row, idx: number[]) => JSON.stringify(idx.map(i => encode(row[i])))

/** SQL のリテラルにする。改行は、Query 画面の「;」分割が文字列を 1 行で読むので、char(10) でつなぐ */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  if (typeof v === 'bigint') return v.toString()
  if (v instanceof Uint8Array) return `X'${hex(v)}'`
  const s = String(v)
  const quote = (t: string) => `'${t.replace(/'/g, "''")}'`
  if (!/[\r\n]/.test(s)) return quote(s)
  const parts: string[] = []
  let buf = ''
  for (const ch of s) {
    if (ch === '\n' || ch === '\r') {
      if (buf) parts.push(quote(buf))
      buf = ''
      parts.push(ch === '\n' ? 'char(10)' : 'char(13)')
    } else {
      buf += ch
    }
  }
  if (buf) parts.push(quote(buf))
  return parts.join(' || ')
}

/** 画面に出す文字列。NULL / BLOB は区別できるようにする */
export function displayValue(v: unknown): { text: string; kind: 'null' | 'blob' | 'text' } {
  if (v === null || v === undefined) return { text: 'NULL', kind: 'null' }
  if (v instanceof Uint8Array) return { text: `BLOB(${v.length} bytes)`, kind: 'blob' }
  const s = String(v)
  return { text: s.length > 300 ? s.slice(0, 300) + '…' : s, kind: 'text' }
}

// ---------------------------------------------------------------------------
// テーブル一覧
// ---------------------------------------------------------------------------

const isUserTable = (t: { name: string; type: string }) => t.type === 'table' && !t.name.toLowerCase().startsWith('sqlite_')

/** A・B のテーブルを名前（大文字小文字は区別しない）でそろえた一覧。A の並び → B にだけあるもの */
export function listTables(a: Database, b: Database): TableEntry[] {
  const out: TableEntry[] = []
  const byLower = new Map<string, TableEntry>()
  for (const t of a.table_info.filter(isUserTable)) {
    const e: TableEntry = { name: t.name, nameA: t.name }
    out.push(e)
    byLower.set(t.name.toLowerCase(), e)
  }
  for (const t of b.table_info.filter(isUserTable)) {
    const e = byLower.get(t.name.toLowerCase())
    if (e) e.nameB = t.name
    else out.push({ name: t.name, nameB: t.name })
  }
  return out
}

const infoOf = (db: Database, name?: string) => (name ? db.table_info.find(t => t.name === name) : undefined)

/** 既定の比較キー: A・B の両方にある主キー列（主キーが無い / 片方にしか無いときは空） */
export function defaultKeys(a: Database, b: Database, entry: TableEntry): string[] {
  const ta = infoOf(a, entry.nameA)
  const tb = infoOf(b, entry.nameB)
  if (!ta || !tb) return []
  const inB = new Set(tb.fields.map(f => f.name.toLowerCase()))
  const pks = ta.fields.filter(f => f.pk > 0).sort((x, y) => x.pk - y.pk)
  if (pks.length === 0 || !pks.every(f => inB.has(f.name.toLowerCase()))) return []
  return pks.map(f => f.name)
}

/** 両方にある列の名前（A の並び） */
export function commonColumns(a: Database, b: Database, entry: TableEntry): string[] {
  const ta = infoOf(a, entry.nameA)
  const tb = infoOf(b, entry.nameB)
  if (!ta || !tb) return []
  const inB = new Set(tb.fields.map(f => f.name.toLowerCase()))
  return ta.fields.filter(f => inB.has(f.name.toLowerCase())).map(f => f.name)
}

// ---------------------------------------------------------------------------
// 差分の計算
// ---------------------------------------------------------------------------

function readRows(db: Database, table: string, cols: string[]): Row[] {
  const stmt = db.prepare(`SELECT ${cols.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}`)
  try {
    const rows: Row[] = []
    while (stmt.step()) rows.push(stmt.get())
    return rows
  } finally {
    stmt.free()
  }
}

export function readCreateSql(db: Database, table: string): string[] {
  const out: string[] = []
  const stmt = db.prepare(`SELECT type, sql FROM sqlite_master WHERE tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL AND type IN ('table', 'index') ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name`)
  try {
    stmt.bind([table])
    while (stmt.step()) {
      const [, sql] = stmt.get()
      out.push(String(sql).trim().replace(/;+\s*$/, '') + ';')
    }
  } finally {
    stmt.free()
  }
  return out
}

const emptyDiff = (name: string): TableDiff => ({
  name,
  status: 'same',
  columns: [],
  colsOnlyA: [],
  colsOnlyB: [],
  typeDiffs: [],
  keyCols: [],
  added: [],
  removed: [],
  changed: [],
  countA: 0,
  countB: 0,
  createSql: [],
})

/**
 * 1 つのテーブルの差分を計算する（A → B）。
 * @param keyCols 突き合わせに使う列。空なら全列が一致する行どうしで突き合わせる
 */
export function diffTable(a: Database, b: Database, entry: TableEntry, keyCols: string[]): TableDiff {
  const d = emptyDiff(entry.name)

  // 片方にしかないテーブル: その側の全行が「追加」または「削除」になる
  if (!entry.nameA || !entry.nameB) {
    const onlyA = !!entry.nameA
    const db = onlyA ? a : b
    const real = (onlyA ? entry.nameA : entry.nameB)!
    const cols = infoOf(db, real)!.fields.map(f => f.name)
    d.status = onlyA ? 'onlyA' : 'onlyB'
    d.columns = cols
    try {
      const rows = readRows(db, real, cols)
      if (onlyA) d.removed = rows
      else d.added = rows
      d.countA = onlyA ? rows.length : 0
      d.countB = onlyA ? 0 : rows.length
      d.createSql = readCreateSql(db, real)
    } catch (e) {
      d.status = 'error'
      d.error = String(e)
    }
    return d
  }

  const ta = infoOf(a, entry.nameA)!
  const tb = infoOf(b, entry.nameB)!
  const lowerB = new Map(tb.fields.map(f => [f.name.toLowerCase(), f]))
  const lowerA = new Set(ta.fields.map(f => f.name.toLowerCase()))
  d.columns = commonColumns(a, b, entry)
  d.colsOnlyA = ta.fields.filter(f => !lowerB.has(f.name.toLowerCase())).map(f => f.name)
  d.colsOnlyB = tb.fields.filter(f => !lowerA.has(f.name.toLowerCase())).map(f => f.name)
  for (const f of ta.fields) {
    const g = lowerB.get(f.name.toLowerCase())
    if (g && (f.type || '').toUpperCase() !== (g.type || '').toUpperCase()) d.typeDiffs.push(`${f.name}: ${f.type || '(なし)'} → ${g.type || '(なし)'}`)
  }

  if (d.columns.length === 0) {
    d.status = 'error'
    d.error = '共通の列がありません'
    return d
  }

  const colIdx = new Map(d.columns.map((c, i) => [c.toLowerCase(), i]))
  const keyIdx: number[] = []
  for (const k of keyCols) {
    const i = colIdx.get(k.toLowerCase())
    if (i !== undefined && !keyIdx.includes(i)) keyIdx.push(i)
  }
  d.keyCols = keyIdx.map(i => d.columns[i])

  let rowsA: Row[]
  let rowsB: Row[]
  try {
    rowsA = readRows(a, entry.nameA, d.columns)
    rowsB = readRows(b, entry.nameB, d.columns)
  } catch (e) {
    d.status = 'error'
    d.error = String(e)
    return d
  }
  d.countA = rowsA.length
  d.countB = rowsB.length

  if (keyIdx.length > 0) {
    // キーで突き合わせる。キーが重複していると行を特定できないので、エラーにして別のキーを選んでもらう
    const mapA = new Map<string, number>()
    let dupA = 0
    rowsA.forEach((r, i) => {
      const k = keyOf(r, keyIdx)
      if (mapA.has(k)) dupA++
      else mapA.set(k, i)
    })
    const seenB = new Set<string>()
    let dupB = 0
    for (const r of rowsB) {
      const k = keyOf(r, keyIdx)
      if (seenB.has(k)) dupB++
      else seenB.add(k)
    }
    if (dupA > 0 || dupB > 0) {
      d.status = 'error'
      d.error = `キー（${d.keyCols.join(', ')}）が一意ではありません（重複: A ${dupA} 行 / B ${dupB} 行）。キーの列を増やしてください`
      return d
    }
    const matchedA = new Uint8Array(rowsA.length)
    for (const rb of rowsB) {
      const i = mapA.get(keyOf(rb, keyIdx))
      if (i === undefined) {
        d.added.push(rb)
        continue
      }
      matchedA[i] = 1
      const ra = rowsA[i]
      const cols: number[] = []
      for (let c = 0; c < d.columns.length; c++) if (!sameValue(ra[c], rb[c])) cols.push(c)
      if (cols.length > 0) d.changed.push({ before: ra, after: rb, cols })
    }
    rowsA.forEach((r, i) => {
      if (!matchedA[i]) d.removed.push(r)
    })
  } else {
    // 全列一致で突き合わせる（同じ行が複数あれば、個数の差だけを追加 / 削除とする）
    const all = d.columns.map((_, i) => i)
    const bucket = new Map<string, { idx: number[]; used: number }>()
    rowsA.forEach((r, i) => {
      const k = keyOf(r, all)
      const e = bucket.get(k)
      if (e) e.idx.push(i)
      else bucket.set(k, { idx: [i], used: 0 })
    })
    const matchedA = new Uint8Array(rowsA.length)
    for (const rb of rowsB) {
      const e = bucket.get(keyOf(rb, all))
      if (e && e.used < e.idx.length) matchedA[e.idx[e.used++]] = 1
      else d.added.push(rb)
    }
    rowsA.forEach((r, i) => {
      if (!matchedA[i]) d.removed.push(r)
    })
  }

  d.status = d.added.length + d.removed.length + d.changed.length > 0 ? 'diff' : 'same'
  return d
}

// ---------------------------------------------------------------------------
// 向きの入れ替え・差分 SQL
// ---------------------------------------------------------------------------

/** 「source を target と同じにする」立場から見た差分 */
export interface OrientedDiff {
  /** source にだけある行 = 削除する行 */
  toDelete: Row[]
  /** target にだけある行 = 追加する行 */
  toInsert: Row[]
  /** 値が違う行（from = source の値、to = target の値） */
  toUpdate: { from: Row; to: Row; cols: number[] }[]
}

/** swapped = false: source = A, target = B。true: source = B, target = A */
export function orient(d: TableDiff, swapped: boolean): OrientedDiff {
  if (!swapped) return { toDelete: d.removed, toInsert: d.added, toUpdate: d.changed.map(c => ({ from: c.before, to: c.after, cols: c.cols })) }
  return { toDelete: d.added, toInsert: d.removed, toUpdate: d.changed.map(c => ({ from: c.after, to: c.before, cols: c.cols })) }
}

export interface SqlOptions {
  swapped: boolean
  /** 実行対象 / 目標の表示名（ファイル名） */
  sourceName: string
  targetName: string
  /** BEGIN; を付けるか。Query 画面は実行前に自動でトランザクションを張るので、付けない */
  begin: boolean
}

export interface SqlResult {
  sql: string
  inserts: number
  updates: number
  deletes: number
  /** ; で終わる文の数（コメントを除く） */
  statements: number
}

const where = (cols: string[], idx: number[], row: Row) => idx.map(i => (row[i] === null || row[i] === undefined ? `${quoteIdentifier(cols[i])} IS NULL` : `${quoteIdentifier(cols[i])} = ${sqlLiteral(row[i])}`)).join(' AND ')

/** 差分 SQL を作る。対象は呼び出し側が選んだテーブル（エラーのテーブルは飛ばす） */
export function buildDiffSql(diffs: TableDiff[], opt: SqlOptions): SqlResult {
  const lines: string[] = []
  let inserts = 0
  let updates = 0
  let deletes = 0
  let statements = 0
  const emit = (s: string) => {
    lines.push(s)
    statements++
  }

  const body: string[] = []
  for (const d of diffs) {
    if (d.status === 'error' || d.status === 'same') continue
    const o = orient(d, opt.swapped)
    const t = quoteIdentifier(d.name)
    const sourceHas = opt.swapped ? d.status !== 'onlyA' : d.status !== 'onlyB'
    const targetHas = opt.swapped ? d.status !== 'onlyB' : d.status !== 'onlyA'
    const keyIdx = d.keyCols.map(k => d.columns.indexOf(k))
    const all = d.columns.map((_, i) => i)

    lines.length = 0
    const head = `-- ===== ${d.name}: 追加 ${o.toInsert.length} / 変更 ${o.toUpdate.length} / 削除 ${o.toDelete.length} =====`
    lines.push(head)

    if (!sourceHas && targetHas) {
      // 実行対象に無いテーブル: 作ってから全行を入れる
      for (const c of d.createSql) emit(c)
    }
    if (sourceHas && !targetHas) {
      // 目標に無いテーブル: 破壊的なので、コメントにしておく（必要なら外して使う）
      lines.push(`-- DROP TABLE ${t};`)
      body.push(lines.join('\n'))
      continue
    }
    if (d.colsOnlyA.length + d.colsOnlyB.length > 0) {
      lines.push(`-- 注意: 片方にしかない列は対象外です（${[...d.colsOnlyA.map(c => `A のみ: ${c}`), ...d.colsOnlyB.map(c => `B のみ: ${c}`)].join(', ')}）`)
    }
    if (keyIdx.length === 0 && sourceHas && targetHas) {
      lines.push('-- 注意: キー無し（全列一致）で比較しています。DELETE は ROWID のあるテーブルが前提です')
    }

    // 削除 → 変更 → 追加 の順（UNIQUE 制約にぶつかりにくい）
    for (const r of o.toDelete) {
      if (keyIdx.length > 0) emit(`DELETE FROM ${t} WHERE ${where(d.columns, keyIdx, r)};`)
      else emit(`DELETE FROM ${t} WHERE rowid IN (SELECT rowid FROM ${t} WHERE ${where(d.columns, all, r)} LIMIT 1);`)
      deletes++
    }
    for (const u of o.toUpdate) {
      const set = u.cols.map(c => `${quoteIdentifier(d.columns[c])} = ${sqlLiteral(u.to[c])}`).join(', ')
      emit(`UPDATE ${t} SET ${set} WHERE ${where(d.columns, keyIdx, u.from)};`)
      updates++
    }
    if (o.toInsert.length > 0) {
      const colList = d.columns.map(quoteIdentifier).join(', ')
      for (const r of o.toInsert) {
        emit(`INSERT INTO ${t} (${colList}) VALUES (${r.map(sqlLiteral).join(', ')});`)
        inserts++
      }
    }
    body.push(lines.join('\n'))
  }

  const out: string[] = [
    '-- sqlitegns 差分 SQL',
    `-- 実行対象: ${opt.sourceName}`,
    `-- 目標    : ${opt.targetName}（この DB と同じ内容にする）`,
    `-- 内容    : INSERT ${inserts} / UPDATE ${updates} / DELETE ${deletes}`,
    '',
  ]
  if (inserts + updates + deletes === 0 && body.length === 0) {
    out.push('-- 差分はありません')
    return { sql: out.join('\n') + '\n', inserts, updates, deletes, statements: 0 }
  }
  if (opt.begin) out.push('BEGIN;', '')
  out.push(body.join('\n\n'), '', 'COMMIT;')
  return { sql: out.join('\n') + '\n', inserts, updates, deletes, statements }
}
