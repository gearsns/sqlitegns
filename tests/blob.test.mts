import initSqlJs from 'sql.js'
import { blobKey, isBlobPlaceholderText, recordBlobCells, toCellValue } from '../src/lib/cells'
import { captureResult, planPlaceholders, resolvePlaceholders } from '../src/lib/placeholders'
let f = 0
const ok = (c: boolean, m: string) => {
  if (!c) f++
  console.log(c ? '✓' : '✗', m)
}
const throws = (fn: () => unknown) => {
  try {
    fn()
    return null
  } catch (e) {
    return String(e)
  }
}

const SQL = await initSqlJs()
const db = new SQL.Database()
db.run('create table t(name text, data blob, memo text)') // 主キー無し → Edit は ROWID を先頭列に足す
db.run('insert into t values (?, ?, ?)', ['a', new Uint8Array([1, 2, 3, 4]), 'x'])
db.run('insert into t values (?, ?, ?)', ['b', null, '[BLOB 3 bytes]']) // TEXT に本当にその文字列が入っている行
db.run('insert into t values (?, ?, ?)', ['c', new Uint8Array(0), 'z']) // 空の BLOB（長さ 0）も BLOB

// ---- Edit と同じ流れ: ROWID を先頭に足して SELECT し、BLOB の位置を記録する ----
const blobCells = new Set<string>()
const data: unknown[][] = []
for (const raw of db.exec('select rowid, * from t')[0].values) {
  recordBlobCells(blobCells, data.length, raw)
  data.push(raw.map(toCellValue))
}
ok(blobCells.has(blobKey(0, 2)), 'ROWID 列ぶんずれても、BLOB 列（列番号 2）の位置が記録される')
ok(blobCells.has(blobKey(2, 2)), '長さ 0 の BLOB も BLOB として記録される')
ok(!blobCells.has(blobKey(1, 2)), 'NULL は BLOB ではない')
ok(!blobCells.has(blobKey(1, 3)), 'TEXT に入っている「[BLOB 3 bytes]」は、BLOB と取り違えない（位置で判断）')
ok(blobCells.size === 2, '記録されるのは BLOB の 2 セルだけ')
ok(data[0][2] === '[BLOB 4 bytes]', 'グリッドの値は表示用の文字列になっている（これが書き戻されるのを防ぐ）')

// ---- 貼り付けの拒否判定 ----
ok(isBlobPlaceholderText('[BLOB 12 bytes]'), '表示用の文字列は検出する')
ok(!isBlobPlaceholderText('[BLOB 12 bytes] x') && !isBlobPlaceholderText('BLOB') && !isBlobPlaceholderText(5) && !isBlobPlaceholderText(null), '普通の値は検出しない')

// ---- Query の「%項目名:行番号%」 ----
const run = (statements: string[], results: { columns: string[]; data: unknown[][]; blobs: Set<string> }[]) => {
  const plan = planPlaceholders(statements)
  results.forEach(r => captureResult(plan, r.columns, r.data as never, r.blobs))
  return plan
}
const plan = run(['update t set data = %data:1% where rowid = %rowid:1%', "select '%name:1%'"], [{ columns: ['rowid', 'name', 'data'], data: data.map(r => r.slice(0, 3)), blobs: blobCells }])
const err = throws(() => resolvePlaceholders(plan.statements[0], plan))
ok(err !== null && err.includes('BLOB'), 'BLOB の項目を埋め込もうとするとエラー（文字列で上書きしない）')
ok(resolvePlaceholders(plan.statements[1], plan) === "select 'a'", 'BLOB 以外の項目は、これまでどおり埋め込める')
const plan2 = run(['select %data:1%'], [{ columns: ['data'], data: [['[BLOB 4 bytes]']], blobs: new Set([blobKey(0, 0)]) }, { columns: ['data'], data: [['plain']], blobs: new Set() }])
ok(resolvePlaceholders(plan2.statements[0], plan2) === 'select plain', 'あとの結果表で BLOB でなくなれば、また埋め込める（最後に出た値が使われる）')

if (f) {
  console.log(`${f} failed`)
  process.exit(1)
}
