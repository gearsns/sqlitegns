// DDL エディタの計算部分（UI に依存しない）。
//  - loadTableDef  : 既存テーブルの定義を DB から読み、編集用のモデルにする
//  - buildDdl      : 編集後のモデルと元のモデルを比べ、実行する SQL（新規 / ALTER / 作り直し）を作る
//  - applyDdl      : 作った SQL を 1 トランザクションで実行する
// 定義は PRAGMA と sqlite_master の SQL 文の両方から読む（CHECK・COLLATE・生成列などは PRAGMA に出ないため）。

import type Database from './database'
import { quoteIdentifier as q } from './sqlText'

// ---------------------------------------------------------------------------
// モデル
// ---------------------------------------------------------------------------

let idSeq = 1
/** 編集中の行（列・制約・インデックス…）を、名前が変わっても追えるようにする通し番号 */
export const newId = () => idSeq++

export type FkAction = 'NO ACTION' | 'RESTRICT' | 'SET NULL' | 'SET DEFAULT' | 'CASCADE'
export const FK_ACTIONS: FkAction[] = ['NO ACTION', 'RESTRICT', 'SET NULL', 'SET DEFAULT', 'CASCADE']

export interface ColumnDef {
  id: number
  name: string
  /** 宣言した型（空でもよい） */
  type: string
  notNull: boolean
  /** 0 = 主キーではない。1 以上 = 主キーの何番目か */
  pk: number
  autoIncrement: boolean
  unique: boolean
  /** DEFAULT の式（SQL の文字列。空なら無し） */
  default: string
  collate: string
  /** CHECK ( ) の中身（空なら無し） */
  check: string
  /** 生成列の式（空なら通常の列） */
  generated: string
  /** 生成列が STORED か（false なら VIRTUAL） */
  genStored: boolean
}

export interface FkDef {
  id: number
  /** この表の列（ColumnDef.id） */
  cols: number[]
  refTable: string
  /** 参照先の列名。空なら参照先の主キー */
  refCols: string[]
  onUpdate: FkAction
  onDelete: FkAction
}

export interface UniqueDef {
  id: number
  cols: number[]
}

export interface IndexColDef {
  /** 列を選んだとき、その列の id（列名を変えても追従する） */
  colId?: number
  /** colId が無いときの式 */
  expr: string
  desc: boolean
}

export interface IndexDef {
  id: number
  name: string
  unique: boolean
  cols: IndexColDef[]
  /** WHERE の式（部分インデックス。空なら無し） */
  where: string
}

export interface TriggerDef {
  id: number
  /** CREATE TRIGGER 文の全文 */
  sql: string
  /** 読み込んだときの全文（新規なら undefined） */
  origSql?: string
  /** 読み込んだときのトリガー名（DROP に使う） */
  origName?: string
}

export interface TableDef {
  name: string
  columns: ColumnDef[]
  fks: FkDef[]
  uniques: UniqueDef[]
  /** テーブル制約の CHECK ( ) の中身 */
  checks: string[]
  indexes: IndexDef[]
  triggers: TriggerDef[]
  withoutRowid: boolean
  strict: boolean
  /** 読み込んだときの行数（新規は 0） */
  rowCount: number
}

export const newColumn = (name = ''): ColumnDef => ({
  id: newId(),
  name,
  type: 'TEXT',
  notNull: false,
  pk: 0,
  autoIncrement: false,
  unique: false,
  default: '',
  collate: '',
  check: '',
  generated: '',
  genStored: false,
})

export const newFk = (): FkDef => ({ id: newId(), cols: [], refTable: '', refCols: [], onUpdate: 'NO ACTION', onDelete: 'NO ACTION' })

/** 新規テーブルの初期状態（id 列だけ） */
export function emptyTableDef(): TableDef {
  const id = newColumn('id')
  id.type = 'INTEGER'
  id.pk = 1
  id.autoIncrement = true
  return { name: '', columns: [id], fks: [], uniques: [], checks: [], indexes: [], triggers: [], withoutRowid: false, strict: false, rowCount: 0 }
}

export const newTriggerSql = (table: string) => `CREATE TRIGGER trg_${table || 'table'}_after_insert\nAFTER INSERT ON ${q(table || 'table')}\nFOR EACH ROW\nBEGIN\n  SELECT 1;\nEND`

export const cloneDef = (def: TableDef): TableDef => structuredClone(def)

// ---------------------------------------------------------------------------
// SQL 文字列の小道具
// ---------------------------------------------------------------------------

type Row = Record<string, any>

function query(database: Database, sql: string, params: unknown[] = []): Row[] {
  const out: Row[] = []
  for (const res of database.db!.exec(sql, params as any)) {
    for (const values of res.values) {
      const row: Row = {}
      res.columns.forEach((c, i) => (row[c] = values[i]))
      out.push(row)
    }
  }
  return out
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`

/** 識別子のクォートを外す */
export function unquoteIdent(s: string): string {
  const t = s.trim()
  if (t.length >= 2) {
    const a = t[0]
    const b = t[t.length - 1]
    if ((a === '"' && b === '"') || (a === '`' && b === '`')) return t.slice(1, -1).split(a + a).join(a)
    if (a === '[' && b === ']') return t.slice(1, -1)
  }
  return t
}

/** s[i] が引用符・コメントの始まりなら、その終わりの次の位置を返す。そうでなければ i */
function skipQuoted(s: string, i: number): number {
  const c = s[i]
  if (c === "'" || c === '"' || c === '`') {
    let j = i + 1
    while (j < s.length) {
      if (s[j] === c) {
        if (s[j + 1] === c) {
          j += 2
          continue
        }
        return j + 1
      }
      j++
    }
    return s.length
  }
  if (c === '[') {
    const k = s.indexOf(']', i + 1)
    return k < 0 ? s.length : k + 1
  }
  if (c === '-' && s[i + 1] === '-') {
    const k = s.indexOf('\n', i)
    return k < 0 ? s.length : k
  }
  if (c === '/' && s[i + 1] === '*') {
    const k = s.indexOf('*/', i + 2)
    return k < 0 ? s.length : k + 2
  }
  return i
}

/** s[open] の "(" に対応する ")" の位置。無ければ -1 */
function findClose(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; ) {
    const k = skipQuoted(s, i)
    if (k !== i) {
      i = k
      continue
    }
    if (s[i] === '(') depth++
    else if (s[i] === ')') {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return -1
}

/** 括弧の外にあるカンマで分ける */
function splitTop(s: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < s.length; ) {
    const k = skipQuoted(s, i)
    if (k !== i) {
      i = k
      continue
    }
    const c = s[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ',' && depth === 0) {
      parts.push(s.slice(start, i))
      start = i + 1
    }
    i++
  }
  parts.push(s.slice(start))
  return parts
}

/** 文字列リテラルとコメントを空白に置き換えた同じ長さの文字列（正規表現で探すため） */
const mask = (s: string) => s.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'/g, m => ' '.repeat(m.length))

/** 先頭の識別子を読む */
function readIdent(s: string, from: number): { name: string; end: number } | null {
  let i = from
  while (i < s.length && /\s/.test(s[i])) i++
  if (i >= s.length) return null
  const k = skipQuoted(s, i)
  if (k !== i && s[i] !== '-' && s[i] !== '/') return { name: unquoteIdent(s.slice(i, k)), end: k }
  const m = /^[^\s(),;]+/.exec(s.slice(i))
  return m ? { name: m[0], end: i + m[0].length } : null
}

/** 先頭のコメントを取り除く */
function stripLeadingComments(s: string): string {
  let t = s
  for (;;) {
    const n = t.replace(/^\s*(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/, '')
    if (n === t) return t.trim()
    t = n
  }
}

/**
 * 式の中の識別子を、対応表（小文字の旧名 → 新名）で置き換える。
 * 文字列リテラル・コメントの中は触らない。
 */
export function renameIdents(sql: string, map: Map<string, string>): string {
  if (map.size === 0) return sql
  const re = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*/g
  return sql.replace(re, tok => {
    if (tok.startsWith("'") || tok.startsWith('--') || tok.startsWith('/*')) return tok
    const to = map.get(unquoteIdent(tok).toLowerCase())
    return to === undefined ? tok : q(to)
  })
}

/** CREATE TRIGGER 文からトリガー名を取り出す */
export function triggerName(sql: string): string {
  const m = /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(stripLeadingComments(sql))
  if (!m) return ''
  const body = stripLeadingComments(sql)
  return readIdent(body, m[0].length)?.name ?? ''
}

// ---------------------------------------------------------------------------
// DEFAULT の式
// ---------------------------------------------------------------------------

/** DEFAULT に書く形にする（リテラルや CURRENT_… 以外は括弧で囲む） */
export function defaultSql(d: string): string {
  const t = d.trim()
  if (!t) return ''
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(t) || /^0x[0-9a-f]+$/i.test(t)) return t
  if (/^'(?:[^']|'')*'$/.test(t)) return t
  if (/^[xX]'[0-9a-fA-F]*'$/.test(t)) return t
  if (/^(NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i.test(t)) return t
  if (t.startsWith('(') && findClose(t, 0) === t.length - 1) return t
  return `(${t})`
}

/** ALTER TABLE ... ADD COLUMN に書ける DEFAULT か（定数だけ。式や CURRENT_… は不可） */
const isConstantDefault = (d: string) => {
  const s = defaultSql(d)
  return s !== '' && !s.startsWith('(') && !/^CURRENT_/i.test(s)
}

// ---------------------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------------------

export interface SchemaContext {
  /** SQLite のバージョン（3.35.0 → 3035000） */
  version: number
  /** PRAGMA foreign_keys が ON か */
  fkOn: boolean
  /** 編集中のテーブルに属するもの以外の、テーブル・ビュー・インデックス・トリガーの名前（小文字） */
  objects: Set<string>
  /** 外部キーの参照先に選べるテーブルと、その列名（編集中のテーブルを含む） */
  tables: { name: string; columns: string[] }[]
  /** ビューまたはトリガーが 1 つでもあるか（テーブル名の付け替えで検査に引っかかるため） */
  hasViewsOrTriggers: boolean
  /** すべてのビュー（列を消す・名前を変えるとき、壊れないか注意するため） */
  views: { name: string; sql: string }[]
}

export function loadContext(database: Database, ownTable?: string): SchemaContext {
  const own = ownTable?.toLowerCase()
  const objects = new Set<string>()
  let hasViewsOrTriggers = false
  const views: { name: string; sql: string }[] = []
  for (const r of query(database, 'SELECT type, name, tbl_name, sql FROM sqlite_master')) {
    if (r.type === 'view' || r.type === 'trigger') hasViewsOrTriggers = true
    if (r.type === 'view') views.push({ name: String(r.name), sql: String(r.sql ?? '') })
    if (own !== undefined && String(r.tbl_name).toLowerCase() === own) continue
    objects.add(String(r.name).toLowerCase())
  }
  const ver = String(query(database, 'SELECT sqlite_version() AS v')[0]?.v ?? '0.0.0')
    .split('.')
    .map(n => parseInt(n, 10) || 0)
  const fkOn = Number(query(database, 'PRAGMA foreign_keys')[0]?.foreign_keys ?? 0) === 1
  return {
    version: ver[0] * 1_000_000 + (ver[1] ?? 0) * 1_000 + (ver[2] ?? 0),
    fkOn,
    objects,
    tables: database.table_info.filter(t => t.type === 'table' && !t.name.toLowerCase().startsWith('sqlite_')).map(t => ({ name: t.name, columns: t.fields.map(f => f.name) })),
    hasViewsOrTriggers,
    views,
  }
}

/** CREATE TABLE 文を、本体（括弧の中）と末尾（WITHOUT ROWID / STRICT）に分ける */
function splitCreateTable(sql: string): { body: string; tail: string } | null {
  const s = stripLeadingComments(sql)
  for (let i = 0; i < s.length; ) {
    const k = skipQuoted(s, i)
    if (k !== i) {
      i = k
      continue
    }
    if (s[i] === '(') {
      const close = findClose(s, i)
      if (close < 0) return null
      return { body: s.slice(i + 1, close), tail: s.slice(close + 1) }
    }
    i++
  }
  return null
}

interface ColumnExtra {
  collate: string
  check: string
  generated: string
  genStored: boolean
  autoIncrement: boolean
}

/** 列定義 1 つぶんの文字列から、PRAGMA に出ない情報を取り出す */
function parseColumnExtra(rest: string): ColumnExtra {
  const m = mask(rest)
  const extra: ColumnExtra = { collate: '', check: '', generated: '', genStored: false, autoIncrement: /\bAUTOINCREMENT\b/i.test(m), }
  const col = /\bCOLLATE\s+(\S+)/i.exec(m)
  if (col) extra.collate = rest.slice(col.index + col[0].length - col[1].length, col.index + col[0].length)

  const checks: string[] = []
  for (const c of m.matchAll(/\bCHECK\s*\(/gi)) {
    const open = c.index! + c[0].length - 1
    const close = findClose(rest, open)
    if (close > open) checks.push(rest.slice(open + 1, close).trim())
  }
  extra.check = checks.length <= 1 ? (checks[0] ?? '') : checks.map(x => `(${x})`).join(' AND ')

  const gen = /\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(/i.exec(m)
  if (gen) {
    const open = gen.index + gen[0].length - 1
    const close = findClose(rest, open)
    if (close > open) {
      extra.generated = rest.slice(open + 1, close).trim()
      extra.genStored = /^\s*STORED\b/i.test(rest.slice(close + 1))
    }
  }
  return extra
}

export function loadTableDef(database: Database, name: string): TableDef {
  const master = query(database, "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", [name])[0]
  const sql = String(master?.sql ?? '')

  // 列
  let infoRows: Row[]
  try {
    infoRows = query(database, `PRAGMA table_xinfo(${lit(name)})`)
  } catch {
    infoRows = query(database, `PRAGMA table_info(${lit(name)})`)
  }
  const parts = splitCreateTable(sql)
  const extras = new Map<string, ColumnExtra>()
  const checks: string[] = []
  if (parts) {
    for (const raw of splitTop(parts.body)) {
      const seg = stripLeadingComments(raw)
      if (!seg) continue
      if (/^(CONSTRAINT\b|PRIMARY\s+KEY\b|UNIQUE\b|CHECK\b|FOREIGN\s+KEY\b)/i.test(seg)) {
        let rest = seg
        const cm = /^CONSTRAINT\b/i.exec(rest)
        if (cm) {
          const cid = readIdent(rest, cm[0].length)
          rest = cid ? rest.slice(cid.end).trim() : ''
        }
        if (/^CHECK\s*\(/i.test(rest)) {
          const open = rest.indexOf('(')
          const close = findClose(rest, open)
          if (close > open) checks.push(rest.slice(open + 1, close).trim())
        }
        continue
      }
      const id = readIdent(seg, 0)
      if (id) extras.set(id.name.toLowerCase(), parseColumnExtra(seg.slice(id.end)))
    }
  }

  const columns: ColumnDef[] = infoRows.map(r => {
    const extra = extras.get(String(r.name).toLowerCase())
    const generated = Number(r.hidden ?? 0) >= 2
    return {
      id: newId(),
      name: String(r.name),
      type: String(r.type ?? ''),
      notNull: Number(r.notnull) === 1,
      pk: Number(r.pk),
      autoIncrement: !!extra?.autoIncrement && Number(r.pk) > 0,
      unique: false,
      default: r.dflt_value == null ? '' : String(r.dflt_value),
      collate: extra?.collate ?? '',
      check: extra?.check ?? '',
      generated: generated ? (extra?.generated ?? '') : '',
      genStored: generated ? Number(r.hidden) === 3 : false,
    }
  })
  const byName = new Map(columns.map(c => [c.name.toLowerCase(), c]))
  const idOf = (n: unknown) => byName.get(String(n).toLowerCase())?.id

  // 外部キー
  const fkMap = new Map<number, FkDef>()
  for (const r of query(database, `PRAGMA foreign_key_list(${lit(name)})`)) {
    let fk = fkMap.get(Number(r.id))
    if (!fk) {
      fk = { id: newId(), cols: [], refTable: String(r.table), refCols: [], onUpdate: r.on_update as FkAction, onDelete: r.on_delete as FkAction }
      fkMap.set(Number(r.id), fk)
    }
    const cid = idOf(r.from)
    if (cid !== undefined) fk.cols.push(cid)
    if (r.to != null) fk.refCols.push(String(r.to))
  }

  // UNIQUE 制約（1 列なら列の UNIQUE、複数列ならテーブルの UNIQUE）
  const uniques: UniqueDef[] = []
  for (const r of query(database, `PRAGMA index_list(${lit(name)})`)) {
    if (r.origin !== 'u') continue
    const ids = query(database, `PRAGMA index_info(${lit(String(r.name))})`).map(x => idOf(x.name)).filter((x): x is number => x !== undefined)
    if (ids.length === 1) columns.find(c => c.id === ids[0])!.unique = true
    else if (ids.length > 1) uniques.push({ id: newId(), cols: ids })
  }

  // インデックス（CREATE INDEX で作ったもの）
  const indexes: IndexDef[] = []
  for (const r of query(database, "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name=? COLLATE NOCASE AND sql IS NOT NULL ORDER BY rowid", [name])) {
    const idx = parseIndexSql(String(r.sql), String(r.name), columns)
    if (idx) indexes.push(idx)
  }

  const triggers: TriggerDef[] = query(database, "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE ORDER BY rowid", [name]).map(r => ({
    id: newId(),
    sql: String(r.sql),
    origSql: String(r.sql),
    origName: String(r.name),
  }))

  let rowCount = 0
  try {
    rowCount = Number(query(database, `SELECT count(*) AS n FROM ${q(name)}`)[0]?.n ?? 0)
  } catch {
    // 数えられなくても編集はできる
  }

  const tail = mask(parts?.tail ?? '')
  return {
    name,
    columns,
    fks: [...fkMap.values()],
    uniques,
    checks,
    indexes,
    triggers,
    withoutRowid: /\bWITHOUT\s+ROWID\b/i.test(tail),
    strict: /\bSTRICT\b/i.test(tail),
    rowCount,
  }
}

function parseIndexSql(sql: string, name: string, columns: ColumnDef[]): IndexDef | null {
  const s = stripLeadingComments(sql)
  const head = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(s)
  if (!head) return null
  const idxName = readIdent(s, head[0].length)
  if (!idxName) return null
  const on = /^\s*ON\b/i.exec(s.slice(idxName.end))
  if (!on) return null
  const tbl = readIdent(s, idxName.end + on[0].length)
  if (!tbl) return null
  const open = s.indexOf('(', tbl.end)
  if (open < 0) return null
  const close = findClose(s, open)
  if (close < 0) return null
  const cols: IndexColDef[] = splitTop(s.slice(open + 1, close)).map(item => {
    let text = item.trim()
    const desc = /\s+DESC\s*$/i.test(mask(text))
    if (desc || /\s+ASC\s*$/i.test(mask(text))) text = text.replace(/\s+(ASC|DESC)\s*$/i, '')
    const col = columns.find(c => c.name.toLowerCase() === unquoteIdent(text).toLowerCase())
    return col ? { colId: col.id, expr: '', desc } : { expr: text, desc }
  })
  const where = /^\s*WHERE\s+([\s\S]*?)\s*;?\s*$/i.exec(s.slice(close + 1))
  return { id: newId(), name: name || idxName.name, unique: !!head[1], cols, where: where?.[1] ?? '' }
}

/** ビュー / テーブルの CREATE 文（sqlite_master の sql） */
export function loadObjectSql(database: Database, name: string): { type: string; sql: string } | null {
  const r = query(database, "SELECT type, sql FROM sqlite_master WHERE type IN ('table','view') AND name=?", [name])[0]
  return r ? { type: String(r.type), sql: String(r.sql ?? '') } : null
}

// ---------------------------------------------------------------------------
// SQL の組み立て
// ---------------------------------------------------------------------------

const colById = (def: TableDef) => new Map(def.columns.map(c => [c.id, c]))

function columnSql(c: ColumnDef, inlinePk: boolean): string {
  const parts = [q(c.name)]
  if (c.type.trim()) parts.push(c.type.trim())
  if (inlinePk) parts.push(c.autoIncrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY')
  if (c.notNull) parts.push('NOT NULL')
  if (c.unique) parts.push('UNIQUE')
  if (!c.generated && defaultSql(c.default)) parts.push(`DEFAULT ${defaultSql(c.default)}`)
  if (c.collate.trim()) parts.push(`COLLATE ${c.collate.trim()}`)
  if (c.check.trim()) parts.push(`CHECK (${c.check.trim()})`)
  if (c.generated.trim()) parts.push(`GENERATED ALWAYS AS (${c.generated.trim()}) ${c.genStored ? 'STORED' : 'VIRTUAL'}`)
  return parts.join(' ')
}

function fkSql(def: TableDef, fk: FkDef, selfFrom?: string): string {
  const byId = colById(def)
  const cols = fk.cols.map(id => q(byId.get(id)?.name ?? '?')).join(', ')
  const ref = selfFrom !== undefined && fk.refTable.toLowerCase() === selfFrom.toLowerCase() ? def.name : fk.refTable
  let s = `FOREIGN KEY (${cols}) REFERENCES ${q(ref)}`
  const refCols = fk.refCols.filter(x => x.trim())
  if (refCols.length) s += ` (${refCols.map(q).join(', ')})`
  if (fk.onUpdate !== 'NO ACTION') s += ` ON UPDATE ${fk.onUpdate}`
  if (fk.onDelete !== 'NO ACTION') s += ` ON DELETE ${fk.onDelete}`
  return s
}

/** CREATE TABLE 文。name を渡すと、その名前で作る（作り直しの一時テーブル用） */
export function createTableSql(def: TableDef, name = def.name, selfFrom?: string): string {
  const pks = def.columns.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk)
  const inlinePk = pks.length === 1 && pks[0].autoIncrement
  const lines = def.columns.map(c => '  ' + columnSql(c, inlinePk && pks[0].id === c.id))
  if (pks.length && !inlinePk) lines.push(`  PRIMARY KEY (${pks.map(c => q(c.name)).join(', ')})`)
  const byId = colById(def)
  for (const u of def.uniques) lines.push(`  UNIQUE (${u.cols.map(id => q(byId.get(id)?.name ?? '?')).join(', ')})`)
  for (const ck of def.checks) if (ck.trim()) lines.push(`  CHECK (${ck.trim()})`)
  for (const fk of def.fks) lines.push('  ' + fkSql(def, fk, selfFrom))
  const opts = [def.withoutRowid ? 'WITHOUT ROWID' : '', def.strict ? 'STRICT' : ''].filter(Boolean).join(', ')
  return `CREATE TABLE ${q(name)} (\n${lines.join(',\n')}\n)${opts ? ' ' + opts : ''}`
}

function indexColsSql(def: TableDef, idx: IndexDef): string {
  const byId = colById(def)
  return idx.cols.map(c => (c.colId !== undefined ? q(byId.get(c.colId)?.name ?? '?') : c.expr.trim()) + (c.desc ? ' DESC' : '')).join(', ')
}

export function createIndexSql(def: TableDef, idx: IndexDef, table = def.name): string {
  return `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${q(idx.name)} ON ${q(table)} (${indexColsSql(def, idx)})${idx.where.trim() ? ` WHERE ${idx.where.trim()}` : ''}`
}

/** テーブル名に依らない、インデックスの中身の比較用の文字列 */
const indexSig = (def: TableDef, idx: IndexDef) => createIndexSql(def, idx, '#')

const normTrigger = (sql: string) => sql.trim().replace(/;+\s*$/, '')

// ---------------------------------------------------------------------------
// 検証
// ---------------------------------------------------------------------------

export interface Issue {
  level: 'error' | 'warn' | 'info'
  text: string
}

const STRICT_TYPES = new Set(['INT', 'INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY'])

export function validate(def: TableDef, orig: TableDef | null, ctx: SchemaContext): Issue[] {
  const out: Issue[] = []
  const err = (text: string) => out.push({ level: 'error', text })
  const warn = (text: string) => out.push({ level: 'warn', text })

  const tname = def.name.trim()
  if (!tname) err('テーブル名を入力してください。')
  else {
    if (tname.toLowerCase().startsWith('sqlite_')) err('「sqlite_」で始まる名前は使えません。')
    if (ctx.objects.has(tname.toLowerCase())) err(`「${tname}」という名前のテーブル / ビュー / インデックス / トリガーが、すでにあります。`)
  }

  if (def.columns.length === 0) err('列が 1 つもありません。')
  const seen = new Set<string>()
  for (const c of def.columns) {
    const n = c.name.trim()
    if (!n) {
      err('名前の無い列があります。')
      continue
    }
    if (seen.has(n.toLowerCase())) err(`列名「${n}」が重複しています。`)
    seen.add(n.toLowerCase())
    if (def.strict && !STRICT_TYPES.has(c.type.trim().toUpperCase())) err(`STRICT テーブルの列の型は INT / INTEGER / REAL / TEXT / BLOB / ANY のどれかです（列: ${n}）。`)
    if (c.generated.trim() && defaultSql(c.default)) err(`生成列には DEFAULT を付けられません（列: ${n}）。`)
    if (c.generated.trim() && c.pk > 0) err(`生成列は主キーにできません（列: ${n}）。`)
    if (c.autoIncrement && !(c.pk > 0)) err(`AUTOINCREMENT は主キーの列にだけ付けられます（列: ${n}）。`)
  }

  const pks = def.columns.filter(c => c.pk > 0)
  const auto = pks.filter(c => c.autoIncrement)
  if (auto.length) {
    if (pks.length !== 1 || pks[0].type.trim().toUpperCase() !== 'INTEGER') err('AUTOINCREMENT は、型が INTEGER の列 1 つだけの主キーに付けられます。')
    if (def.withoutRowid) err('WITHOUT ROWID のテーブルには AUTOINCREMENT を付けられません。')
  }
  if (def.withoutRowid && pks.length === 0) err('WITHOUT ROWID のテーブルには主キーが必要です。')

  for (const fk of def.fks) {
    if (fk.cols.length === 0) err('外部キーに、この表の列が選ばれていません。')
    if (!fk.refTable.trim()) err('外部キーの参照先テーブルが選ばれていません。')
    const refCols = fk.refCols.filter(x => x.trim())
    if (refCols.length && refCols.length !== fk.cols.length) err('外部キーの、この表の列と参照先の列の数が合いません。')
  }
  for (const u of def.uniques) if (u.cols.length < 2) err('テーブルの UNIQUE には 2 列以上を選んでください（1 列なら、列の UNIQUE を使います）。')

  const idxNames = new Set<string>()
  for (const idx of def.indexes) {
    const n = idx.name.trim()
    if (!n) err('名前の無いインデックスがあります。')
    else {
      if (idxNames.has(n.toLowerCase())) err(`インデックス名「${n}」が重複しています。`)
      idxNames.add(n.toLowerCase())
      if (ctx.objects.has(n.toLowerCase()) || n.toLowerCase() === tname.toLowerCase()) err(`インデックス名「${n}」は、ほかのテーブル / ビュー / インデックス / トリガーが使っています。`)
    }
    if (idx.cols.length === 0) err(`インデックス「${n || '(名前なし)'}」に列がありません。`)
    for (const c of idx.cols) {
      if (c.colId !== undefined && !def.columns.some(x => x.id === c.colId)) err(`インデックス「${n}」が、存在しない列を使っています。`)
      if (c.colId === undefined && !c.expr.trim()) err(`インデックス「${n}」に、空の列があります。`)
    }
  }

  const trgNames = new Set<string>()
  for (const t of def.triggers) {
    const n = triggerName(t.sql)
    if (!n) {
      err('トリガーの SQL が「CREATE TRIGGER 名前 …」で始まっていません。')
      continue
    }
    if (trgNames.has(n.toLowerCase())) err(`トリガー名「${n}」が重複しています。`)
    trgNames.add(n.toLowerCase())
    if (ctx.objects.has(n.toLowerCase())) err(`トリガー名「${n}」は、ほかのオブジェクトが使っています。`)
    if (!/\bEND\s*;?\s*$/i.test(mask(t.sql))) warn(`トリガー「${n}」の SQL が END で終わっていません。`)
  }

  // データに関する注意（既存テーブルの編集のとき）
  if (orig) {
    const origById = new Map(orig.columns.map(c => [c.id, c]))
    for (const c of def.columns) {
      const o = origById.get(c.id)
      if (!o) {
        if (c.notNull && !c.generated && (!defaultSql(c.default) || /^NULL$/i.test(defaultSql(c.default))) && orig.rowCount > 0) warn(`NOT NULL の列「${c.name}」を、DEFAULT 無しで追加します。既存の ${orig.rowCount} 行があるため失敗します。DEFAULT を指定してください。`)
        if ((c.unique || c.pk > 0) && orig.rowCount > 1 && !c.generated) warn(`列「${c.name}」は UNIQUE / 主キーですが、既存の行には同じ値（空）が入るため、2 行以上あると失敗します。`)
        continue
      }
      if (c.notNull && !o.notNull && !defaultSql(c.default)) warn(`列「${c.name}」を NOT NULL にします。NULL が入っている行があると失敗します。`)
      if (c.unique && !o.unique) warn(`列「${c.name}」を UNIQUE にします。同じ値の行があると失敗します。`)
    }
    for (const o of orig.columns) if (!def.columns.some(c => c.id === o.id) && orig.rowCount > 0) warn(`列「${o.name}」を削除します。この列のデータは失われます。`)
  }
  return out
}

// ---------------------------------------------------------------------------
// 差分から SQL を作る
// ---------------------------------------------------------------------------

export interface Step {
  comment?: string
  sql: string
}

export interface BuildResult {
  /** create: 新規 / alter: ALTER TABLE だけで済む / rebuild: 作り直し / none: 変更なし */
  mode: 'create' | 'alter' | 'rebuild' | 'none'
  /** 作り直しになった理由 */
  reasons: string[]
  steps: Step[]
  issues: Issue[]
  /** 外部キーの検査を止めてから実行する必要があるか（作り直し） */
  needsFkOff: boolean
  /** PRAGMA legacy_alter_table を使うか */
  usesLegacy: boolean
}

const colSig = (c: ColumnDef) => JSON.stringify([c.type.trim(), c.notNull, defaultSql(c.default), c.unique, c.collate.trim(), c.check.trim(), c.generated.trim(), c.genStored, c.autoIncrement])
const sortedJson = (xs: unknown[]) => xs.map(x => JSON.stringify(x)).sort().join('|')

function fkSigs(def: TableDef, selfFrom?: string) {
  return sortedJson(def.fks.map(fk => [fk.cols, (selfFrom !== undefined && fk.refTable.toLowerCase() === selfFrom.toLowerCase() ? '#self' : fk.refTable).toLowerCase(), fk.refCols.filter(x => x.trim()), fk.onUpdate, fk.onDelete]))
}

function pickRowidName(a: string[], b: string[]): string | null {
  const used = new Set([...a, ...b].map(x => x.toLowerCase()))
  return ['rowid', '_rowid_', 'oid'].find(n => !used.has(n)) ?? null
}

export function buildDdl(def: TableDef, orig: TableDef | null, ctx: SchemaContext, forceRebuild = false): BuildResult {
  const issues = validate(def, orig, ctx)
  const result: BuildResult = { mode: orig ? 'none' : 'create', reasons: [], steps: [], issues, needsFkOff: false, usesLegacy: false }
  const name = def.name.trim() || '(名前未設定)'
  const named: TableDef = { ...def, name }

  // ---- 新規 ----
  if (!orig) {
    result.steps.push({ sql: createTableSql(named) })
    for (const idx of def.indexes) result.steps.push({ sql: createIndexSql(named, idx) })
    for (const t of def.triggers) result.steps.push({ sql: normTrigger(t.sql) })
    return result
  }

  // ---- 既存 ----
  const origById = new Map(orig.columns.map(c => [c.id, c]))
  const retained = def.columns.filter(c => origById.has(c.id))
  const added = def.columns.filter(c => !origById.has(c.id))
  const dropped = orig.columns.filter(o => !def.columns.some(c => c.id === o.id))
  const renamed = retained.filter(c => c.name !== origById.get(c.id)!.name)
  const tableRenamed = name !== orig.name

  // 作り直しが必要な理由
  const reasons: string[] = []
  const why = (s: string) => reasons.push(s)
  if (forceRebuild) why('「作り直し方式を使う」が選ばれています。')
  if (def.withoutRowid !== orig.withoutRowid || def.strict !== orig.strict) why('WITHOUT ROWID / STRICT を変更しました。')
  const pkSig = (d: TableDef) => JSON.stringify(d.columns.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.id))
  if (pkSig(def) !== pkSig(orig)) why('主キーを変更しました。')
  if (fkSigs(def, orig.name) !== fkSigs(orig, orig.name)) why('外部キーを変更しました。')
  if (sortedJson(def.uniques.map(u => [...u.cols].sort())) !== sortedJson(orig.uniques.map(u => [...u.cols].sort()))) why('複数列の UNIQUE を変更しました。')
  if (JSON.stringify(def.checks.map(x => x.trim()).filter(Boolean)) !== JSON.stringify(orig.checks.map(x => x.trim()).filter(Boolean))) why('テーブルの CHECK を変更しました。')
  const attrChanged = retained.filter(c => colSig(c) !== colSig(origById.get(c.id)!))
  if (attrChanged.length) why(`列の型・NOT NULL・DEFAULT・UNIQUE・COLLATE・CHECK・生成列などを変更しました（${attrChanged.map(c => c.name).join(', ')}）。`)
  if (JSON.stringify(retained.map(c => c.id)) !== JSON.stringify(orig.columns.filter(o => def.columns.some(c => c.id === o.id)).map(o => o.id))) why('列の順序を変更しました。')
  const lastRetained = Math.max(-1, ...retained.map(c => def.columns.indexOf(c)))
  if (added.some(c => def.columns.indexOf(c) < lastRetained)) why('既存の列より前に、新しい列を挿入しました（ALTER TABLE では末尾にしか追加できません）。')
  for (const c of added) {
    const d = defaultSql(c.default)
    if (c.pk > 0 || c.unique) why(`追加する列「${c.name}」が主キー / UNIQUE です（ALTER TABLE ADD COLUMN では付けられません）。`)
    else if (c.generated.trim() && c.genStored) why(`追加する列「${c.name}」が STORED の生成列です（ALTER TABLE ADD COLUMN では VIRTUAL だけです）。`)
    else if (!c.generated.trim() && d && !isConstantDefault(c.default)) why(`追加する列「${c.name}」の DEFAULT が式です（ALTER TABLE ADD COLUMN では定数だけです）。`)
    else if (c.notNull && !c.generated.trim() && (!d || /^NULL$/i.test(d))) why(`追加する列「${c.name}」が DEFAULT 無しの NOT NULL です（ALTER TABLE ADD COLUMN では付けられません）。`)
  }
  for (const o of dropped) {
    if (o.pk > 0 || o.unique || orig.uniques.some(u => u.cols.includes(o.id)) || orig.fks.some(f => f.cols.includes(o.id))) why(`削除する列「${o.name}」が、主キー / UNIQUE / 外部キーに含まれています。`)
  }
  if (dropped.length && ctx.version < 3_035_000) why('この SQLite は ALTER TABLE DROP COLUMN に対応していません。')
  if (renamed.length && ctx.version < 3_025_000) why('この SQLite は ALTER TABLE RENAME COLUMN に対応していません。')
  const oldNames = new Map(renamed.map(c => [origById.get(c.id)!.name.toLowerCase(), c.id]))
  const swap = renamed.some(c => oldNames.has(c.name.toLowerCase()) && oldNames.get(c.name.toLowerCase()) !== c.id)
  if (swap) why('列名の入れ替え・連鎖した名前変更があります。')
  // 作り直しの前に RENAME COLUMN を済ませると、ビューや他のテーブルのトリガーの参照を SQLite が書き換えてくれる
  const preRename = reasons.length > 0 && renamed.length > 0 && !swap && ctx.version >= 3_025_000

  // ビューが、消える / 名前が変わる列を使っていないか（ざっくり名前で探す）
  const gone = [...dropped.map(o => o.name), ...(reasons.length > 0 && !preRename ? renamed.map(c => origById.get(c.id)!.name) : [])]
  for (const v of ctx.views) {
    const body = mask(v.sql)
    const hits = gone.filter(n => new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(n)}([^A-Za-z0-9_]|$)`, 'i').test(body))
    if (hits.length) issues.push({ level: 'warn', text: `ビュー「${v.name}」が、列 ${hits.map(x => `「${x}」`).join('')} を使っている可能性があります。実行後にビューが壊れるかもしれません（先にビューを直してください）。` })
  }

  const rebuild = reasons.length > 0
  const triggerChanged = (t: TriggerDef) => t.origSql === undefined || t.sql !== t.origSql

  // ---- ALTER TABLE だけで済む場合 ----
  if (!rebuild) {
    const steps = result.steps
    // インデックス: 変わった・消えたものを先に消す
    const sigOrig = new Map(orig.indexes.map(i => [i.id, indexSig(orig, i)]))
    const changedIdx = (i: IndexDef) => !sigOrig.has(i.id) || sigOrig.get(i.id) !== indexSig(def, i)
    const stay = new Set(def.indexes.filter(i => !changedIdx(i)).map(i => i.id))
    for (const o of orig.indexes) if (!stay.has(o.id)) steps.push({ sql: `DROP INDEX ${q(o.name)}` })
    for (const o of orig.triggers) {
      const cur = def.triggers.find(t => t.id === o.id)
      if (!cur || triggerChanged(cur)) steps.push({ sql: `DROP TRIGGER ${q(o.origName ?? triggerName(o.sql))}` })
    }
    if (tableRenamed) steps.push({ sql: `ALTER TABLE ${q(orig.name)} RENAME TO ${q(name)}` })
    for (const o of dropped) steps.push({ sql: `ALTER TABLE ${q(name)} DROP COLUMN ${q(o.name)}` })
    for (const c of renamed) steps.push({ sql: `ALTER TABLE ${q(name)} RENAME COLUMN ${q(origById.get(c.id)!.name)} TO ${q(c.name)}` })
    for (const c of added) steps.push({ sql: `ALTER TABLE ${q(name)} ADD COLUMN ${columnSql(c, false)}` })
    for (const i of def.indexes) if (!stay.has(i.id)) steps.push({ sql: createIndexSql(named, i) })
    for (const t of def.triggers) if (triggerChanged(t)) steps.push({ sql: normTrigger(t.sql) })
    result.mode = steps.length ? 'alter' : 'none'
    return result
  }

  // ---- 作り直し ----
  result.mode = 'rebuild'
  result.reasons = reasons
  result.needsFkOff = true
  result.usesLegacy = ctx.hasViewsOrTriggers
  const steps = result.steps

  // 旧い名前を、式の中で新しい名前に直す対応表（いまの列名・テーブル名と重ならないものだけ）
  const nowCols = new Set(def.columns.map(c => c.name.toLowerCase()))
  const colMap = new Map<string, string>()
  for (const c of renamed) {
    const old = origById.get(c.id)!.name.toLowerCase()
    if (!nowCols.has(old)) colMap.set(old, c.name)
  }
  const d = cloneDef(named)
  for (const c of d.columns) {
    c.check = renameIdents(c.check, colMap)
    c.generated = renameIdents(c.generated, colMap)
  }
  d.checks = d.checks.map(x => renameIdents(x, colMap))
  for (const i of d.indexes) {
    for (const c of i.cols) if (c.colId === undefined) c.expr = renameIdents(c.expr, colMap)
    i.where = renameIdents(i.where, colMap)
  }
  const trgMap = new Map(colMap)
  if (tableRenamed && !nowCols.has(orig.name.toLowerCase())) trgMap.set(orig.name.toLowerCase(), name)
  const rewrittenTriggers: string[] = []
  const triggerSqls = d.triggers.map(t => {
    if (triggerChanged(t)) return normTrigger(t.sql)
    const r = renameIdents(t.sql, trgMap)
    if (r !== t.sql) rewrittenTriggers.push(triggerName(t.sql))
    return normTrigger(r)
  })
  if (rewrittenTriggers.length) issues.push({ level: 'warn', text: `トリガー ${rewrittenTriggers.map(x => `「${x}」`).join('')} の本文に出てくる旧い名前を、新しい名前に書き換えました。SQL を確認してください。` })
  if (colMap.size) issues.push({ level: 'info', text: 'CHECK・生成列・インデックスの式にある旧い列名を、新しい列名に書き換えました。' })

  const tmp = (() => {
    let t = `new__${name}`
    while (ctx.objects.has(t.toLowerCase()) || t.toLowerCase() === name.toLowerCase()) t += '_'
    return t
  })()

  if (tableRenamed) steps.push({ comment: 'テーブル名を変える（他のテーブルの外部キー・ビュー・トリガーの参照も SQLite が書き換える）', sql: `ALTER TABLE ${q(orig.name)} RENAME TO ${q(name)}` })

  if (preRename) renamed.forEach((c, i) => steps.push({ comment: i === 0 ? '列名を変える（ビューや他のテーブルのトリガーの参照も SQLite が書き換える）' : undefined, sql: `ALTER TABLE ${q(name)} RENAME COLUMN ${q(origById.get(c.id)!.name)} TO ${q(c.name)}` }))

  steps.push({ comment: '新しい定義で、一時テーブルを作る', sql: createTableSql(d, tmp, orig.name) })

  // データのコピー
  const targets: string[] = []
  const sources: string[] = []
  for (const c of d.columns) {
    const o = origById.get(c.id)
    if (!o || c.generated.trim()) continue
    targets.push(q(c.name))
    sources.push(q(preRename ? c.name : o.name))
  }
  const newHasAlias = d.columns.filter(c => c.pk > 0).length === 1 && d.columns.find(c => c.pk > 0)!.type.trim().toUpperCase() === 'INTEGER'
  if (!orig.withoutRowid && !d.withoutRowid && !newHasAlias) {
    const rn = pickRowidName(orig.columns.map(c => c.name), d.columns.map(c => c.name))
    if (rn) {
      targets.unshift(rn)
      sources.unshift(rn)
    }
  }
  if (targets.length) steps.push({ comment: '元のテーブルから、データをコピーする', sql: `INSERT INTO ${q(tmp)} (${targets.join(', ')})\nSELECT ${sources.join(', ')}\nFROM ${q(name)}` })
  if (orig.columns.some(c => c.autoIncrement) && d.columns.some(c => c.autoIncrement)) {
    steps.push({ comment: 'AUTOINCREMENT の連番を引き継ぐ', sql: `DELETE FROM sqlite_sequence WHERE name = ${lit(tmp)}` })
    steps.push({ sql: `INSERT INTO sqlite_sequence (name, seq) SELECT ${lit(tmp)}, seq FROM sqlite_sequence WHERE name = ${lit(name)}` })
  }
  steps.push({ comment: '元のテーブルを消す（インデックス・トリガーも一緒に消える）', sql: `DROP TABLE ${q(name)}` })
  if (result.usesLegacy) steps.push({ comment: 'ビュー・トリガーがあっても名前の付け替えが通るようにする', sql: 'PRAGMA legacy_alter_table = ON' })
  steps.push({ comment: '一時テーブルを、元の名前にする', sql: `ALTER TABLE ${q(tmp)} RENAME TO ${q(name)}` })
  if (result.usesLegacy) steps.push({ sql: 'PRAGMA legacy_alter_table = OFF' })
  for (const i of d.indexes) steps.push({ comment: i === d.indexes[0] ? 'インデックスを作り直す' : undefined, sql: createIndexSql(d, i) })
  triggerSqls.forEach((sql, i) => steps.push({ comment: i === 0 ? 'トリガーを作り直す' : undefined, sql }))
  return result
}

// ---------------------------------------------------------------------------
// スクリプト化・実行
// ---------------------------------------------------------------------------

const endSemi = (s: string) => s.trim().replace(/;+\s*$/, '') + ';'

/**
 * Query タブに渡す / .sql に保存するスクリプトにする。
 * Query 画面は実行前に自動でトランザクションを張るので、begin は false にする（末尾の COMMIT; で確定）。
 */
export function toScript(r: BuildResult, opts: { begin: boolean }): string {
  if (r.steps.length === 0) return '-- 変更はありません'
  const out: string[] = []
  if (r.mode === 'rebuild') {
    out.push('-- テーブルを作り直します（SQLite 公式の手順）。')
    if (opts.begin) out.push('PRAGMA foreign_keys = OFF;')
    else out.push('-- 外部キーの検査が ON のとき（PRAGMA foreign_keys = ON）は、トランザクションの外で OFF にしてから実行してください。', '-- （Query 画面では、トランザクション内なので PRAGMA foreign_keys は効きません。ダイアログの「適用」なら自動で切り替えます）')
    out.push('')
  }
  if (opts.begin) out.push('BEGIN;', '')
  for (const s of r.steps) {
    if (s.comment) out.push(`-- ${s.comment}`)
    out.push(endSemi(s.sql), '')
  }
  if (r.mode === 'rebuild') out.push('-- 外部キーの違反がないか確かめる（行が出たら違反あり）', 'PRAGMA foreign_key_check;', '')
  out.push('COMMIT;')
  if (r.mode === 'rebuild' && opts.begin) out.push('PRAGMA foreign_keys = ON;')
  return out.join('\n')
}

const pragmaFk = (database: Database) => Number(query(database, 'PRAGMA foreign_keys')[0]?.foreign_keys ?? 0) === 1

/**
 * 組み立てた SQL を 1 つのトランザクションで実行する。失敗したら全部取り消して例外を投げる。
 * 呼び出し側で、成功したら database.refresh() とスキーマ更新の通知をすること。
 */
export function applyDdl(database: Database, result: BuildResult): void {
  const db = database.db
  if (!db) throw new Error('DB が開かれていません')
  const wasFk = pragmaFk(database)
  let toggled = false
  if (result.needsFkOff && wasFk) {
    db.run('PRAGMA foreign_keys = OFF')
    toggled = !pragmaFk(database) // トランザクション内では効かない
  }
  let own = false
  try {
    db.run('BEGIN')
    own = true
  } catch {
    db.run('SAVEPOINT ddl_editor') // すでにトランザクションの中
  }
  try {
    for (const s of result.steps) db.run(s.sql)
    if (result.mode === 'rebuild' && wasFk) {
      const bad = query(database, 'PRAGMA foreign_key_check')
      if (bad.length) throw new Error(`外部キーの違反が ${bad.length} 件あります（例: テーブル ${bad[0].table} の行 ${bad[0].rowid}）。変更は取り消しました。`)
    }
    db.run(own ? 'COMMIT' : 'RELEASE ddl_editor')
  } catch (e) {
    try {
      if (own) db.run('ROLLBACK')
      else {
        db.run('ROLLBACK TO ddl_editor')
        db.run('RELEASE ddl_editor')
      }
    } catch {
      // 取り消すものが無い
    }
    throw e
  } finally {
    if (result.usesLegacy) {
      try {
        db.run('PRAGMA legacy_alter_table = OFF')
      } catch {
        // 無視
      }
    }
    if (toggled) db.run('PRAGMA foreign_keys = ON')
  }
}

// ---------------------------------------------------------------------------
// 削除・ビュー
// ---------------------------------------------------------------------------

export const dropSql = (type: 'table' | 'view', name: string) => `DROP ${type === 'view' ? 'VIEW' : 'TABLE'} ${q(name)}`

/** ビューを作り直す SQL（DROP → CREATE） */
export function buildViewSql(origName: string | null, sql: string): Step[] {
  const steps: Step[] = []
  if (origName) steps.push({ sql: `DROP VIEW ${q(origName)}` })
  steps.push({ sql: sql.trim().replace(/;+\s*$/, '') })
  return steps
}
