// スキーマ（DDL）の差分比較。画面（DiffDialog / SchemaPane）から切り離した、計算と SQL 生成だけのモジュール。
//
// 方針:
//  - 一覧（サマリ）は「A のみ / B のみ / 違い」と、向きに依らない言い方で出す（向きの入れ替えで中身が変わらない）。
//  - SQL は、DDL エディタの buildDdl をそのまま使う。「実行対象（source）の定義」→「目標（target）の定義」への変更として渡すので、
//    ALTER TABLE で済むか・作り直し（SQLite 公式の手順）が要るかの判定、ビュー・トリガーへの注意も、DDL エディタと同じになる。
//  - 列・インデックス・トリガーは名前（大文字小文字は区別しない）で「同じもの」とみなす。名前の変更は、削除 + 追加に見える。

import type Database from './database'
import { buildDdl, cloneDef, defaultSql, loadContext, loadTableDef, triggerName, type ColumnDef, type TableDef } from './ddl'
import { readCreateSql, type TableEntry } from './diff'
import { quoteIdentifier } from './sqlText'

export type SchemaKind = 'onlyA' | 'onlyB' | 'diff'
export type SchemaTarget = 'table' | 'column' | 'order' | 'pk' | 'fk' | 'unique' | 'check' | 'option' | 'index' | 'trigger' | 'view'

export interface SchemaChange {
  kind: SchemaKind
  target: SchemaTarget
  name: string
  detail: string
}

export interface TableSchemaDiff {
  /** 表示名 */
  name: string
  entry: TableEntry
  status: 'same' | 'diff' | 'onlyA' | 'onlyB' | 'error'
  changes: SchemaChange[]
  error?: string
}

export interface ViewSchemaDiff {
  name: string
  status: 'same' | 'diff' | 'onlyA' | 'onlyB'
  /** A / B それぞれでの CREATE VIEW 文 */
  sqlA?: string
  sqlB?: string
}

export interface SchemaDiff {
  tables: TableSchemaDiff[]
  views: ViewSchemaDiff[]
  /** 違いの総数（一覧の行数） */
  total: number
}

// ---------------------------------------------------------------------------
// 比較
// ---------------------------------------------------------------------------

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const yn = (v: boolean) => (v ? 'あり' : 'なし')
const orNone = (s: string) => (s.trim() ? s.trim() : 'なし')

/** 列の定義を 1 行で（片方にしかない列の説明に使う） */
export function describeColumn(c: ColumnDef): string {
  const p: string[] = [c.type.trim() || '(型なし)']
  if (c.pk > 0) p.push(c.autoIncrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY')
  if (c.notNull) p.push('NOT NULL')
  if (c.unique) p.push('UNIQUE')
  const d = defaultSql(c.default)
  if (d && !c.generated.trim()) p.push(`DEFAULT ${d}`)
  if (c.collate.trim()) p.push(`COLLATE ${c.collate.trim()}`)
  if (c.check.trim()) p.push(`CHECK (${c.check.trim()})`)
  if (c.generated.trim()) p.push(`AS (${c.generated.trim()}) ${c.genStored ? 'STORED' : 'VIRTUAL'}`)
  return p.join(' ')
}

/** 同じ名前の列の違い（A → B）。主キーかどうかは、テーブルの「主キー」の違いとして別に出す */
function columnDiffs(a: ColumnDef, b: ColumnDef): string[] {
  const out: string[] = []
  const t = (x: ColumnDef) => x.type.trim().toUpperCase()
  if (t(a) !== t(b)) out.push(`型: ${a.type.trim() || '(なし)'} → ${b.type.trim() || '(なし)'}`)
  if (a.notNull !== b.notNull) out.push(`NOT NULL: ${yn(a.notNull)} → ${yn(b.notNull)}`)
  const da = a.generated.trim() ? '' : defaultSql(a.default)
  const db = b.generated.trim() ? '' : defaultSql(b.default)
  if (da !== db) out.push(`DEFAULT: ${orNone(da)} → ${orNone(db)}`)
  if (a.unique !== b.unique) out.push(`UNIQUE: ${yn(a.unique)} → ${yn(b.unique)}`)
  if (a.collate.trim().toUpperCase() !== b.collate.trim().toUpperCase()) out.push(`COLLATE: ${orNone(a.collate)} → ${orNone(b.collate)}`)
  if (norm(a.check) !== norm(b.check)) out.push(`CHECK: ${orNone(a.check)} → ${orNone(b.check)}`)
  if (norm(a.generated) !== norm(b.generated) || (a.generated.trim() && a.genStored !== b.genStored)) {
    const g = (x: ColumnDef) => (x.generated.trim() ? `${norm(x.generated)} ${x.genStored ? 'STORED' : 'VIRTUAL'}` : '')
    out.push(`生成列: ${orNone(g(a))} → ${orNone(g(b))}`)
  }
  if (a.autoIncrement !== b.autoIncrement) out.push(`AUTOINCREMENT: ${yn(a.autoIncrement)} → ${yn(b.autoIncrement)}`)
  return out
}

const colNames = (def: TableDef, ids: number[]) => ids.map(id => def.columns.find(c => c.id === id)?.name ?? '?')

function fkText(def: TableDef, fk: TableDef['fks'][number]): string {
  let s = `(${colNames(def, fk.cols).join(', ')}) → ${fk.refTable}`
  const rc = fk.refCols.filter(x => x.trim())
  if (rc.length) s += `(${rc.join(', ')})`
  if (fk.onUpdate !== 'NO ACTION') s += ` ON UPDATE ${fk.onUpdate}`
  if (fk.onDelete !== 'NO ACTION') s += ` ON DELETE ${fk.onDelete}`
  return s
}

function indexText(def: TableDef, idx: TableDef['indexes'][number]): string {
  const cols = idx.cols.map(c => (c.colId !== undefined ? (def.columns.find(x => x.id === c.colId)?.name ?? '?') : c.expr.trim()) + (c.desc ? ' DESC' : '')).join(', ')
  return `${idx.unique ? 'UNIQUE ' : ''}(${cols})${idx.where.trim() ? ` WHERE ${norm(idx.where)}` : ''}`
}

/** 名前のない項目（外部キー・UNIQUE・CHECK）を、中身の文字列で突き合わせる */
function diffAnonymous(out: SchemaChange[], target: SchemaTarget, a: string[], b: string[]) {
  const ka = new Set(a.map(x => x.toLowerCase()))
  const kb = new Set(b.map(x => x.toLowerCase()))
  for (const x of a) if (!kb.has(x.toLowerCase())) out.push({ kind: 'onlyA', target, name: x, detail: '' })
  for (const x of b) if (!ka.has(x.toLowerCase())) out.push({ kind: 'onlyB', target, name: x, detail: '' })
}

interface NamedItem {
  name: string
  /** 画面に出す説明 */
  text: string
  /** 中身が同じかの比較用（空白・大文字小文字をならしたもの） */
  cmp: string
}

/** 同じ名前で突き合わせる（インデックス・トリガー） */
function diffNamed(out: SchemaChange[], target: SchemaTarget, a: Map<string, NamedItem>, b: Map<string, NamedItem>, bodyOnly = false) {
  for (const [k, x] of a) {
    const y = b.get(k)
    if (!y) out.push({ kind: 'onlyA', target, name: x.name, detail: bodyOnly ? '' : x.text })
    else if (x.cmp !== y.cmp) out.push({ kind: 'diff', target, name: x.name, detail: bodyOnly ? '本文が違います' : `A: ${x.text} / B: ${y.text}` })
  }
  for (const [k, y] of b) if (!a.has(k)) out.push({ kind: 'onlyB', target, name: y.name, detail: bodyOnly ? '' : y.text })
}

/** 2 つのテーブル定義の違い（A → B の言い方） */
export function diffDefs(dA: TableDef, dB: TableDef): SchemaChange[] {
  const out: SchemaChange[] = []
  const byB = new Map(dB.columns.map(c => [c.name.toLowerCase(), c]))
  const byA = new Map(dA.columns.map(c => [c.name.toLowerCase(), c]))

  for (const a of dA.columns) {
    const b = byB.get(a.name.toLowerCase())
    if (!b) out.push({ kind: 'onlyA', target: 'column', name: a.name, detail: describeColumn(a) })
    else {
      const d = columnDiffs(a, b)
      if (d.length) out.push({ kind: 'diff', target: 'column', name: a.name, detail: d.join(' / ') })
    }
  }
  for (const b of dB.columns) if (!byA.has(b.name.toLowerCase())) out.push({ kind: 'onlyB', target: 'column', name: b.name, detail: describeColumn(b) })

  const common = (x: TableDef, y: Map<string, ColumnDef>) => x.columns.filter(c => y.has(c.name.toLowerCase())).map(c => c.name.toLowerCase())
  if (common(dA, byB).join('\u0000') !== common(dB, byA).join('\u0000')) out.push({ kind: 'diff', target: 'order', name: '', detail: '共通の列の並び順が違います' })

  const pk = (d: TableDef) => d.columns.filter(c => c.pk > 0).sort((x, y) => x.pk - y.pk).map(c => c.name)
  const pa = pk(dA)
  const pb = pk(dB)
  if (pa.join('\u0000').toLowerCase() !== pb.join('\u0000').toLowerCase()) out.push({ kind: 'diff', target: 'pk', name: '', detail: `(${pa.join(', ') || 'なし'}) → (${pb.join(', ') || 'なし'})` })

  diffAnonymous(out, 'fk', dA.fks.map(f => fkText(dA, f)), dB.fks.map(f => fkText(dB, f)))
  diffAnonymous(
    out,
    'unique',
    dA.uniques.map(u => `(${colNames(dA, u.cols).join(', ')})`),
    dB.uniques.map(u => `(${colNames(dB, u.cols).join(', ')})`),
  )
  diffAnonymous(out, 'check', dA.checks.map(norm).filter(Boolean), dB.checks.map(norm).filter(Boolean))

  if (dA.withoutRowid !== dB.withoutRowid) out.push({ kind: 'diff', target: 'option', name: 'WITHOUT ROWID', detail: `${yn(dA.withoutRowid)} → ${yn(dB.withoutRowid)}` })
  if (dA.strict !== dB.strict) out.push({ kind: 'diff', target: 'option', name: 'STRICT', detail: `${yn(dA.strict)} → ${yn(dB.strict)}` })

  const idx = (d: TableDef) =>
    new Map<string, NamedItem>(
      d.indexes.map(i => {
        const text = indexText(d, i)
        return [i.name.toLowerCase(), { name: i.name, text, cmp: norm(text).toLowerCase() }]
      }),
    )
  diffNamed(out, 'index', idx(dA), idx(dB))

  const trg = (d: TableDef) => new Map<string, NamedItem>(d.triggers.map(t => [triggerName(t.sql).toLowerCase(), { name: triggerName(t.sql), text: '', cmp: norm(t.sql).replace(/;$/, '') }]))
  diffNamed(out, 'trigger', trg(dA), trg(dB), true)
  return out
}

function readViews(db: Database): Map<string, { name: string; sql: string }> {
  const out = new Map<string, { name: string; sql: string }>()
  const stmt = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' AND sql IS NOT NULL ORDER BY name")
  try {
    while (stmt.step()) {
      const [name, sql] = stmt.get()
      out.set(String(name).toLowerCase(), { name: String(name), sql: String(sql).trim().replace(/;+\s*$/, '') })
    }
  } finally {
    stmt.free()
  }
  return out
}

const fieldCount = (db: Database, name?: string) => db.table_info.find(t => t.name === name)?.fields.length ?? 0

function diffOneTable(a: Database, b: Database, e: TableEntry): TableSchemaDiff {
  if (!e.nameB) return { name: e.name, entry: e, status: 'onlyA', changes: [{ kind: 'onlyA', target: 'table', name: e.name, detail: `${fieldCount(a, e.nameA)} 列` }] }
  if (!e.nameA) return { name: e.name, entry: e, status: 'onlyB', changes: [{ kind: 'onlyB', target: 'table', name: e.name, detail: `${fieldCount(b, e.nameB)} 列` }] }
  try {
    const changes = diffDefs(loadTableDef(a, e.nameA), loadTableDef(b, e.nameB))
    return { name: e.name, entry: e, status: changes.length ? 'diff' : 'same', changes }
  } catch (err) {
    return { name: e.name, entry: e, status: 'error', changes: [], error: String(err) }
  }
}

/** A と B のスキーマの差分。entries は diff.ts の listTables の結果 */
export function diffSchema(a: Database, b: Database, entries: TableEntry[]): SchemaDiff {
  const tables = entries.map(e => diffOneTable(a, b, e))
  const va = readViews(a)
  const vb = readViews(b)
  const views: ViewSchemaDiff[] = []
  for (const [k, x] of va) {
    const y = vb.get(k)
    if (!y) views.push({ name: x.name, status: 'onlyA', sqlA: x.sql })
    else views.push({ name: x.name, status: norm(x.sql) === norm(y.sql) ? 'same' : 'diff', sqlA: x.sql, sqlB: y.sql })
  }
  for (const [k, y] of vb) if (!va.has(k)) views.push({ name: y.name, status: 'onlyB', sqlB: y.sql })
  let total = views.filter(v => v.status !== 'same').length
  for (const t of tables) total += t.status === 'error' ? 1 : t.changes.length
  return { tables, views, total }
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/**
 * target の定義を、source の定義に合わせて「同じもの」の目印（id）を付け替える。
 * buildDdl は id で「残る列 / 追加する列 / 消す列」を判断するので、同じ名前の列・インデックス・トリガーには同じ id を付ける。
 */
export function alignDef(source: TableDef, target: TableDef): TableDef {
  const t = cloneDef(target)
  const srcCols = new Map(source.columns.map(c => [c.name.toLowerCase(), c]))
  const idMap = new Map<number, number>()
  for (const c of t.columns) {
    const m = srcCols.get(c.name.toLowerCase())
    if (m) {
      idMap.set(c.id, m.id)
      c.id = m.id
      c.name = m.name // 大文字小文字だけの違いは、名前の変更にしない
    }
  }
  const re = (id: number) => idMap.get(id) ?? id
  for (const fk of t.fks) fk.cols = fk.cols.map(re)
  for (const u of t.uniques) u.cols = u.cols.map(re)
  for (const i of t.indexes) for (const c of i.cols) if (c.colId !== undefined) c.colId = re(c.colId)

  const srcIdx = new Map(source.indexes.map(i => [i.name.toLowerCase(), i]))
  for (const i of t.indexes) {
    const m = srcIdx.get(i.name.toLowerCase())
    if (m) {
      i.id = m.id
      i.name = m.name
    }
  }
  const srcTrg = new Map(source.triggers.map(x => [triggerName(x.sql).toLowerCase(), x]))
  for (const x of t.triggers) {
    const m = srcTrg.get(triggerName(x.sql).toLowerCase())
    if (m) {
      x.id = m.id
      x.origSql = m.sql
      if (norm(x.sql) === norm(m.sql)) x.sql = m.sql // 空白だけの違いは、変更にしない
    } else {
      x.origSql = undefined
    }
  }
  t.name = source.name
  t.rowCount = source.rowCount
  return t
}

export interface SchemaSqlOptions {
  /** false: A に実行して B と同じにする / true: B に実行して A と同じにする */
  swapped: boolean
  sourceName: string
  targetName: string
  /** BEGIN; を付けるか。Query 画面は実行前に自動でトランザクションを張るので、付けない */
  begin: boolean
}

export interface SchemaSqlIssue {
  table: string
  level: 'error' | 'warn'
  text: string
}

export interface SchemaSqlResult {
  sql: string
  /** ; で終わる文の数（コメントを除く） */
  statements: number
  /** 作り直し（テーブルを作り直す手順）になったテーブル */
  rebuilds: string[]
  issues: SchemaSqlIssue[]
}

const semi = (s: string) => s.trim().replace(/;+\s*$/, '') + ';'

/** スキーマ差分から SQL を作る（スキーマに差のあるテーブルとビューが全部対象） */
export function buildSchemaSql(a: Database, b: Database, diff: SchemaDiff, opt: SchemaSqlOptions): SchemaSqlResult {
  const source = opt.swapped ? b : a
  const target = opt.swapped ? a : b
  const issues: SchemaSqlIssue[] = []
  const rebuilds: string[] = []
  const dropViews: string[] = []
  const createViews: string[] = []
  const blocks: string[] = []
  let statements = 0

  for (const t of diff.tables) {
    if (t.status === 'same') continue
    const lines: string[] = []
    const emit = (sql: string, comment?: string) => {
      if (comment) lines.push(`-- ${comment}`)
      lines.push(semi(sql))
      statements++
    }
    const srcName = opt.swapped ? t.entry.nameB : t.entry.nameA
    const tgtName = opt.swapped ? t.entry.nameA : t.entry.nameB

    if (t.status === 'error') {
      blocks.push(`-- ===== ${t.name}: 比較できませんでした =====\n-- ${t.error ?? ''}`)
      continue
    }
    if (!srcName && tgtName) {
      lines.push(`-- ===== ${t.name}: テーブルを作る =====`)
      for (const c of readCreateSql(target, tgtName)) emit(c)
      blocks.push(lines.join('\n'))
      continue
    }
    if (srcName && !tgtName) {
      // 目標に無いテーブル: 破壊的なので、コメントにしておく（必要なら外して使う）
      blocks.push(`-- ===== ${t.name}: 目標に無いテーブル =====\n-- DROP TABLE ${quoteIdentifier(srcName)};`)
      continue
    }
    if (!srcName || !tgtName) continue

    try {
      const defS = loadTableDef(source, srcName)
      const defT = alignDef(defS, loadTableDef(target, tgtName))
      const r = buildDdl(defT, defS, loadContext(source, srcName))
      for (const i of r.issues) if (i.level !== 'info') issues.push({ table: t.name, level: i.level, text: i.text })
      if (r.mode === 'none' || r.steps.length === 0) continue
      lines.push(`-- ===== ${t.name}: ${r.mode === 'rebuild' ? 'テーブルを作り直す' : 'ALTER TABLE などで変更する'} =====`)
      if (r.mode === 'rebuild') {
        rebuilds.push(t.name)
        for (const why of r.reasons) lines.push(`-- 作り直す理由: ${why}`)
      }
      for (const i of r.issues) if (i.level !== 'info') lines.push(`-- ${i.level === 'error' ? '【エラー】' : '注意:'} ${i.text}`)
      for (const s of r.steps) emit(s.sql, s.comment)
      blocks.push(lines.join('\n'))
    } catch (err) {
      blocks.push(`-- ===== ${t.name}: SQL を作れませんでした =====\n-- ${String(err)}`)
      issues.push({ table: t.name, level: 'error', text: String(err) })
    }
  }

  for (const v of diff.views) {
    if (v.status === 'same') continue
    const srcSql = opt.swapped ? v.sqlB : v.sqlA
    const tgtSql = opt.swapped ? v.sqlA : v.sqlB
    const q = quoteIdentifier(v.name)
    if (srcSql && !tgtSql) {
      createViews.push(`-- ビュー ${v.name}: 目標に無いビュー\n-- DROP VIEW ${q};`)
    } else if (!srcSql && tgtSql) {
      createViews.push(`-- ビュー ${v.name}: 作る\n${semi(tgtSql)}`)
      statements++
    } else if (srcSql && tgtSql) {
      dropViews.push(`DROP VIEW ${q};`)
      createViews.push(`-- ビュー ${v.name}: 定義を変える\n${semi(tgtSql)}`)
      statements += 2
    }
  }

  const out: string[] = ['-- sqlitegns スキーマ差分 SQL', `-- 実行対象: ${opt.sourceName}`, `-- 目標    : ${opt.targetName}（スキーマをこの DB と同じにする）`, '-- 注意    : 行のデータは対象外です。追加した列の値は入りません（実行後にもう一度 Compare すると、行の差分に出ます）', '']
  if (statements === 0 && blocks.length === 0 && createViews.length === 0) {
    out.push('-- スキーマの差はありません')
    return { sql: out.join('\n') + '\n', statements: 0, rebuilds, issues }
  }
  if (rebuilds.length) {
    if (opt.begin) out.push('PRAGMA foreign_keys = OFF;')
    else out.push('-- テーブルの作り直しがあります。外部キーの検査が ON（PRAGMA foreign_keys = ON）のときは、トランザクションの外で OFF にしてから実行してください。', '-- （Query 画面はトランザクション内で実行するので、PRAGMA foreign_keys は効きません）')
  }
  if (opt.begin) out.push('BEGIN;', '')
  else if (rebuilds.length) out.push('')
  if (dropViews.length) out.push('-- 定義が変わるビューを、いったん消す（テーブルの変更でビューが邪魔をしないように）', ...dropViews, '')
  out.push(blocks.join('\n\n'))
  if (createViews.length) out.push('', createViews.join('\n\n'))
  if (rebuilds.length) out.push('', '-- 外部キーの違反がないか確かめる（行が出たら違反あり）', 'PRAGMA foreign_key_check;')
  out.push('', 'COMMIT;')
  if (rebuilds.length && opt.begin) out.push('PRAGMA foreign_keys = ON;')
  return { sql: out.join('\n') + '\n', statements, rebuilds, issues }
}
