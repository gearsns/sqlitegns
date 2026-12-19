import initSqlJs, { type Database } from 'sql.js'
// Database クラスの isDirty と同じ判定（total_changes + schema_version）を、実際の SQLite で確かめる
let f = 0
const ok = (c: boolean, m: string) => {
  if (!c) f++
  console.log(c ? '✓' : '✗', m)
}
const sig = (db: Database) => `${db.exec('SELECT total_changes()')[0].values[0][0]}:${db.exec('PRAGMA schema_version')[0].values[0][0]}`

const SQL = await initSqlJs()
const db = new SQL.Database()
let clean = sig(db)
ok(sig(db) === clean, '新規直後は変更なし')
db.exec('SELECT 1')
db.exec('SELECT * FROM sqlite_master')
ok(sig(db) === clean, 'SELECT だけでは変更なし')
db.exec('CREATE TABLE t(a)')
ok(sig(db) !== clean, 'CREATE TABLE で変更あり')
for (const [sql, name] of [['INSERT INTO t VALUES (1)', 'INSERT'], ['UPDATE t SET a=2', 'UPDATE'], ['DELETE FROM t', 'DELETE'], ['ALTER TABLE t ADD COLUMN b', 'ALTER'], ['DROP TABLE t', 'DROP']]) {
  clean = sig(db)
  db.exec(sql)
  ok(sig(db) !== clean, `${name} で変更あり`)
}

const db2 = new SQL.Database()
db2.exec('CREATE TABLE t(a)')
const c2 = sig(db2)
db2.exec('begin immediate transaction')
db2.exec('INSERT INTO t VALUES (1)')
ok(sig(db2) !== c2, '未コミットの変更でも変更あり（Query タブは常にトランザクション中）')

const db3 = new SQL.Database()
db3.exec('CREATE TABLE t(a); INSERT INTO t VALUES (1)')
const bytes = db3.export() // export() は接続を開き直すので、保存後に目印を取り直す
const c3 = sig(db3)
db3.exec('SELECT * FROM t')
ok(sig(db3) === c3, '保存直後に取り直した目印は、SELECT で変わらない')
db3.exec('INSERT INTO t VALUES (2)')
ok(sig(db3) !== c3, '保存後の INSERT で変更あり')

const db4 = new SQL.Database(bytes)
const c4 = sig(db4)
ok(sig(db4) === c4, 'ファイルを開いた直後は変更なし')
db4.exec('ALTER TABLE t ADD COLUMN b')
ok(sig(db4) !== c4, '開いたあとの ALTER で変更あり')

if (f) {
  console.log(`${f} failed`)
  process.exit(1)
}
