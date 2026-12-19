import initSqlJs from 'sql.js'
import { diffSchema, buildSchemaSql } from '../src/lib/schemaDiff'
import { listTables } from '../src/lib/diff'

const SQL = await initSqlJs()
let fails = 0
const ok = (c: any, m: string) => { if (!c) { fails++; console.log('  ✗ FAIL:', m) } else console.log('  ✓', m) }
const eq = (a: any, b: any, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : `\n      got ${JSON.stringify(a)}\n      exp ${JSON.stringify(b)}`}`)

function mk(setup: string) {
  const db = new SQL.Database()
  db.run(setup)
  const database: any = { db, table_info: [], prepare: (s: string) => db.prepare(s) }
  database.refresh = () => {
    database.table_info = []
    for (const r of db.exec("select name,type from sqlite_master where type in ('table','view') order by type,name")[0]?.values ?? []) {
      const f = db.exec(`pragma table_info('${r[0]}')`)[0]?.values ?? []
      database.table_info.push({ name: r[0], type: r[1], fields: f.map((x: any) => ({ name: x[1], pk: x[5] })) })
    }
  }
  database.refresh()
  return database
}
const rows = (d: any, sql: string) => d.db.exec(sql)[0]?.values ?? []
const A = () => mk(`
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, age INTEGER);
CREATE INDEX idx_users_name ON users(name);
CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT);
CREATE TABLE only_a (x);
CREATE TABLE same_t (id INTEGER PRIMARY KEY, v TEXT);
CREATE VIEW v1 AS SELECT id FROM users;
CREATE VIEW v_a AS SELECT 1 AS one;
INSERT INTO users VALUES (1,'alice',30),(2,'bob',25);
INSERT INTO logs VALUES (1,'hello');
`)
const B = () => mk(`
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', age TEXT, email TEXT);
CREATE INDEX idx_users_name ON users(name, age);
CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT, lvl INTEGER DEFAULT 0);
CREATE TABLE only_b (y INTEGER, z TEXT);
CREATE TABLE same_t (id INTEGER PRIMARY KEY, v TEXT);
CREATE VIEW v1 AS SELECT id, name FROM users;
CREATE VIEW v_b AS SELECT 2 AS two;
`)

console.log('サマリ')
{
  const a = A(), b = B()
  const s = diffSchema(a, b, listTables(a, b))
  const t = (n: string) => s.tables.find(x => x.name === n)!
  eq(t('same_t').status, 'same', '同じテーブルは same')
  eq(t('only_a').status, 'onlyA', 'A のみのテーブル')
  eq(t('only_b').status, 'onlyB', 'B のみのテーブル')
  const u = t('users').changes
  ok(u.some(c => c.target === 'column' && c.kind === 'onlyB' && c.name === 'email'), '列 email は B のみ')
  ok(u.some(c => c.target === 'column' && c.kind === 'diff' && c.name === 'age' && /型: INTEGER → TEXT/.test(c.detail)), '列 age の型が INTEGER → TEXT')
  ok(u.some(c => c.target === 'column' && c.kind === 'diff' && c.name === 'name' && /NOT NULL: なし → あり/.test(c.detail) && /DEFAULT: なし → ''/.test(c.detail)), '列 name の NOT NULL / DEFAULT')
  ok(u.some(c => c.target === 'index' && c.kind === 'diff' && c.name === 'idx_users_name'), 'インデックスの中身の違い')
  ok(u.some(c => c.target === 'index' && c.kind === 'onlyB' && c.name === 'idx_users_email'), 'B のみのインデックス')
  eq(t('logs').changes.map(c => `${c.kind}:${c.name}`), ['onlyB:lvl'], 'logs は列 lvl が B のみ')
  eq(s.views.filter(v => v.status !== 'same').map(v => `${v.status}:${v.name}`).sort(), ['diff:v1', 'onlyA:v_a', 'onlyB:v_b'], 'ビューの違い')
}

console.log('A → B（A に実行すると B のスキーマになる）')
for (const begin of [true, false]) {
  const a = A(), b = B()
  const s = diffSchema(a, b, listTables(a, b))
  const r = buildSchemaSql(a, b, s, { swapped: false, sourceName: 'A', targetName: 'B', begin })
  ok(r.rebuilds.includes('users'), `users は作り直し（begin=${begin}）`)
  ok(!r.rebuilds.includes('logs'), 'logs は ALTER で済む')
  if (!begin) a.db.exec('BEGIN') // Query 画面は、実行前に自動でトランザクションを張る
  a.db.exec(r.sql)
  a.refresh()
  for (const tbl of ['users', 'logs', 'same_t', 'only_b']) eq(rows(a, `pragma table_info('${tbl}')`).map((x: any[]) => x.slice(1)), rows(b, `pragma table_info('${tbl}')`).map((x: any[]) => x.slice(1)), `${tbl} の列が B と一致`)
  const objs = (d: any, skip: string) => rows(d, `select name, sql from sqlite_master where type in ('index','view') and name not like 'sqlite_%' and name <> '${skip}' order by name`).map((x: any[]) => [x[0], String(x[1]).replace(/\s+/g, '')])
  eq(objs(a, 'v_a'), objs(b, ''), 'インデックスとビューが B と一致（A のみのビューは残る）')
  ok(rows(a, "select 1 from sqlite_master where name='only_a'").length === 1, 'A のみのテーブルは消さない（コメント）')
  eq(rows(a, 'select id, name, age from users order by id'), [[1, 'alice', '30'], [2, 'bob', '25']], 'users の行が残り、型変換される')
  eq(rows(a, 'select lvl from logs'), [[0]], '追加した列の DEFAULT が既存行に入る')
  // もう一度比べると、列・テーブル・インデックスの差は（A のみ/B のみのオブジェクトを除き）無い
  const s2 = diffSchema(a, b, listTables(a, b))
  eq(s2.tables.filter(t => t.status === 'diff').length, 0, '実行後は、共通のテーブルに差が無い')
}

console.log('B → A（向きを入れ替える）')
{
  const a = A(), b = B()
  const s = diffSchema(a, b, listTables(a, b))
  const r = buildSchemaSql(a, b, s, { swapped: true, sourceName: 'B', targetName: 'A', begin: true })
  b.db.exec(r.sql)
  b.refresh()
  for (const tbl of ['users', 'logs', 'same_t', 'only_a']) eq(rows(b, `pragma table_info('${tbl}')`).map((x: any[]) => x.slice(1)), rows(a, `pragma table_info('${tbl}')`).map((x: any[]) => x.slice(1)), `${tbl} の列が A と一致`)
  ok(rows(b, "select 1 from sqlite_master where name='only_b'").length === 1, 'B のみのテーブルは消さない')
}

console.log('差が無いとき')
{
  const a = A(), b = A()
  const s = diffSchema(a, b, listTables(a, b))
  eq(s.total, 0, '総数 0')
  const r = buildSchemaSql(a, b, s, { swapped: false, sourceName: 'A', targetName: 'A2', begin: true })
  ok(/スキーマの差はありません/.test(r.sql) && r.statements === 0, '差が無いと明記する')
}

console.log('大文字小文字・空白だけの違いは差にしない')
{
  const a = mk(`CREATE TABLE t (Id INTEGER PRIMARY KEY, Name TEXT); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;`)
  const b = mk(`CREATE TABLE T (id integer PRIMARY KEY, name text); CREATE TRIGGER tr AFTER INSERT ON t BEGIN   SELECT 1;   END;`)
  const s = diffSchema(a, b, listTables(a, b))
  eq(s.total, 0, '差なし')
}

console.log('複合主キー・外部キー・トリガーの変更')
{
  const a = mk(`CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (a INTEGER, b INTEGER, pid INTEGER, PRIMARY KEY (a)); INSERT INTO p VALUES (1); INSERT INTO c VALUES (1,1,1),(2,1,1);`)
  const b = mk(`CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (a INTEGER, b INTEGER, pid INTEGER REFERENCES p(id) ON DELETE CASCADE, PRIMARY KEY (a, b)); CREATE TRIGGER c_ai AFTER INSERT ON c BEGIN SELECT 1; END;`)
  const s = diffSchema(a, b, listTables(a, b))
  const c = s.tables.find(t => t.name === 'c')!.changes
  ok(c.some(x => x.target === 'pk' && x.detail === '(a) → (a, b)'), '主キーの違い')
  ok(c.some(x => x.target === 'fk' && x.kind === 'onlyB'), '外部キーは B のみ')
  ok(c.some(x => x.target === 'trigger' && x.kind === 'onlyB' && x.name === 'c_ai'), 'トリガーは B のみ')
  const r = buildSchemaSql(a, b, s, { swapped: false, sourceName: 'A', targetName: 'B', begin: true })
  a.db.exec(r.sql)
  a.refresh()
  eq(rows(a, "select name from sqlite_master where type='trigger'"), [['c_ai']], 'トリガーが作られる')
  eq(rows(a, "pragma table_info('c')").map((x: any[]) => x[5]), [1, 2, 0], '主キーが (a, b) になる')
  eq(rows(a, 'select count(*) from c'), [[2]], '行は残る')
}

console.log(fails ? `\n${fails} 件失敗` : '\nすべて成功')
process.exit(fails ? 1 : 0)
