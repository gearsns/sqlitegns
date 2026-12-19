import initSqlJs from 'sql.js'
import { loadTableDef, loadContext, buildDdl, applyDdl, toScript, cloneDef, newColumn, newFk, newId, emptyTableDef, createTableSql } from '../src/lib/ddl'

const SQL = await initSqlJs()
let fails = 0
const ok = (c: any, m: string) => { if (!c) { fails++; console.log('  ✗ FAIL:', m) } else console.log('  ✓', m) }
const eq = (a: any, b: any, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : `\n      got ${JSON.stringify(a)}\n      exp ${JSON.stringify(b)}`}`)

function mk(setup: string) {
  const db = new SQL.Database()
  db.run(setup)
  const database: any = { db, table_info: [] }
  database.refresh = () => {
    database.table_info = []
    for (const r of db.exec("select name,type from sqlite_master where type in ('table','view') order by name")[0]?.values ?? []) {
      const f = db.exec(`pragma table_info('${r[0]}')`)[0]?.values ?? []
      database.table_info.push({ name: r[0], type: r[1], fields: f.map((x: any) => ({ name: x[1] })) })
    }
  }
  database.refresh()
  return database
}
const rows = (d: any, sql: string) => d.db.exec(sql)[0]?.values ?? []
const run = (d: any, def: any, orig: any, force = false) => {
  const ctx = loadContext(d, orig?.name)
  const r = buildDdl(def, orig, ctx, force)
  return { r, ctx }
}
const apply = (d: any, def: any, orig: any, force = false) => {
  const { r } = run(d, def, orig, force)
  const errs = r.issues.filter(i => i.level === 'error')
  if (errs.length) throw new Error('validation: ' + errs.map(e => e.text).join(' / '))
  applyDdl(d, r)
  d.refresh()
  return r
}
const BIG = `
CREATE TABLE parent(id INTEGER PRIMARY KEY, nm TEXT);
CREATE TABLE p(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  a TEXT DEFAULT (1+2) NOT NULL,
  b INT DEFAULT 'x y' COLLATE NOCASE CHECK (b>0) CHECK(b<9),
  c TEXT DEFAULT CURRENT_TIMESTAMP UNIQUE,
  d INT GENERATED ALWAYS AS (b*2) STORED,
  e AS (b+1),
  pid INTEGER,
  UNIQUE(a,b),
  CONSTRAINT ck CHECK (a<>'z'),
  FOREIGN KEY (pid) REFERENCES parent(id) ON DELETE CASCADE
);
CREATE INDEX ix_a ON p(a DESC, lower(c)) WHERE b > 1;
CREATE UNIQUE INDEX ix_b ON p("b");
CREATE TRIGGER trg1 AFTER INSERT ON p BEGIN UPDATE p SET a = a || 'x' WHERE id = NEW.id; END;
CREATE TABLE child(id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id));
CREATE VIEW v1 AS SELECT id, a FROM p;
INSERT INTO parent VALUES (1,'one');
INSERT INTO p(a,b,c,pid) VALUES ('r1',1,'c1',1),('r2',2,'c2',1),('r3',3,'c3',NULL);
DELETE FROM p WHERE a LIKE 'r3%';
INSERT INTO child VALUES (1, 2);
`
const sig = (d: any, t: string) => JSON.stringify([rows(d, `pragma table_xinfo('${t}')`).map((r: any) => r.slice(1)), rows(d, `pragma foreign_key_list('${t}')`).map((r: any) => r.slice(1)), rows(d, `pragma index_list('${t}')`).map((r: any) => r.slice(1, 5)).sort()])

console.log('1. 読み込み → CREATE TABLE を作り直して、元と同じ定義になるか')
{
  const d = mk(BIG)
  const def = loadTableDef(d, 'p')
  eq(def.columns.map(c => c.name), ['id', 'a', 'b', 'c', 'd', 'e', 'pid'], '列')
  ok(def.columns[0].autoIncrement && def.columns[0].pk === 1, 'AUTOINCREMENT / PK')
  eq(def.columns[1].default, '1+2', 'DEFAULT 式')
  ok(def.columns[2].collate === 'NOCASE' && def.columns[2].check === '(b>0) AND (b<9)', `COLLATE / CHECK (${def.columns[2].check})`)
  ok(def.columns[3].unique, '列の UNIQUE')
  ok(def.columns[4].generated === 'b*2' && def.columns[4].genStored, '生成列 STORED')
  ok(def.columns[5].generated === 'b+1' && !def.columns[5].genStored, '生成列 VIRTUAL')
  eq(def.uniques.length, 1, '複数列 UNIQUE')
  eq(def.checks, ["a<>'z'"], 'テーブル CHECK')
  eq(def.fks.length, 1, '外部キー')
  eq(def.indexes.map(i => i.name), ['ix_a', 'ix_b'], 'インデックス')
  eq([def.indexes[0].cols.map(c => [c.colId !== undefined, c.expr, c.desc]), def.indexes[0].where], [[[true, '', true], [false, 'lower(c)', false]], 'b > 1'], '式インデックス / DESC / WHERE')
  eq(def.triggers.length, 1, 'トリガー')
  const d2 = mk('CREATE TABLE parent(id INTEGER PRIMARY KEY, nm TEXT);')
  const { r } = run(d2, cloneDef(def), null)
  ok(r.mode === 'create' && r.issues.filter(i => i.level === 'error').length === 0, `create / エラー無し (${r.issues.map(i => i.text)})`)
  applyDdl(d2, r)
  eq(sig(d2, 'p'), sig(d, 'p'), '作り直した定義が元と一致 (xinfo / fk / index_list)')
  eq(rows(d2, "select name from sqlite_master where tbl_name='p' and sql is not null order by name"), rows(d, "select name from sqlite_master where tbl_name='p' and sql is not null order by name"), '索引・トリガーの名前')
}

console.log('2. 何も変えなければ none')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const { r } = run(d, cloneDef(orig), orig)
  eq([r.mode, r.steps.length], ['none', 0], 'none')
}

console.log('3. 列追加 (定数 DEFAULT) → ALTER ADD COLUMN')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  const c = newColumn('memo'); c.default = "'n/a'"; c.notNull = true
  def.columns.push(c)
  const r = apply(d, def, orig)
  eq(r.mode, 'alter', 'alter')
  eq(rows(d, 'select memo from p order by id'), [['n/a'], ['n/a']], '既存行に DEFAULT が入る')
  eq(rows(d, "select count(*) from sqlite_master where name in ('ix_a','ix_b','trg1')"), [[3]], '索引・トリガーは残る')
}

console.log('4. 列名変更 + 列削除 + テーブル名変更 → ALTER')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  def.name = 'p2'
  def.columns.find(c => c.name === 'pid')!.name = 'parent_id'
  def.fks = [] // FK は変えると作り直しになるので、別テスト
  const { r } = run(d, def, orig)
  eq(r.mode, 'rebuild', 'FK を消すと作り直し')
  const def2 = cloneDef(orig)
  def2.name = 'p2'
  def2.columns.find(c => c.name === 'e')!.generated = '' // これも属性変更
  const def3 = cloneDef(orig)
  def3.name = 'p2'
  def3.columns = def3.columns.filter(c => c.name !== 'e')
  // pid は FK に含まれるので名前変更だけ試す (FK は列 id で追うので変更扱いにならない)
  def3.columns.find(c => c.name === 'pid')!.name = 'parent_id'
  const r3 = apply(d, def3, orig)
  eq(r3.mode, 'alter', 'ALTER で済む')
  eq(r3.steps.map(s => s.sql.split('\n')[0]).filter(s => /ALTER/.test(s)), ['ALTER TABLE p RENAME TO p2', 'ALTER TABLE p2 DROP COLUMN e', 'ALTER TABLE p2 RENAME COLUMN pid TO parent_id'], 'ALTER 文の順序')
  eq(rows(d, 'select parent_id from p2 order by id'), [[1], [1]], '名前を変えた列のデータ')
  eq(rows(d, "select name from sqlite_master where tbl_name='p2' and type in ('index','trigger') and sql is not null order by name"), [['ix_a'], ['ix_b'], ['trg1']], '索引・トリガーが新しい名前に付いている')
  eq(rows(d, "select count(*) from child c join p2 on c.pid=p2.id"), [[1]], '他テーブルの FK 参照も追従')
  d.db.run("INSERT INTO p2(a,b,c) VALUES('q',5,'cq')")
  ok(true, '挿入できる（トリガーも動く）')
  eq(rows(d, "select a from p2 where c='cq'"), [['qx']], 'トリガー動作')
}

console.log('5. 型・NOT NULL 変更、FK 変更 → 作り直し（データ・連番・索引・トリガー・ビュー・他表の FK を保つ）')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  def.columns.find(c => c.name === 'b')!.type = 'INTEGER'
  def.columns.find(c => c.name === 'b')!.default = '5'
  def.fks[0].onDelete = 'SET NULL'
  const seqBefore = rows(d, "select seq from sqlite_sequence where name='p'")
  const r = apply(d, def, orig)
  eq(r.mode, 'rebuild', 'rebuild')
  ok(r.reasons.length >= 2, `理由: ${r.reasons.join(' / ')}`)
  eq(rows(d, 'select id,a,b,c from p order by id'), [[1, 'r1x', 1, 'c1'], [2, 'r2x', 2, 'c2']], 'データ保持 (id そのまま)')
  eq(rows(d, "select seq from sqlite_sequence where name='p'"), seqBefore, `AUTOINCREMENT の連番を引き継ぐ (${JSON.stringify(seqBefore)})`)
  eq(rows(d, "select name from sqlite_master where tbl_name='p' and type in ('index','trigger') and sql is not null order by name"), [['ix_a'], ['ix_b'], ['trg1']], '索引・トリガー復元')
  eq(rows(d, "select name from sqlite_master where type='view'"), [['v1']], 'ビュー残る')
  eq(rows(d, 'select count(*) from v1'), [[2]], 'ビューが動く')
  eq(rows(d, "select count(*) from sqlite_master where name like 'new__%'"), [[0]], '一時テーブルが残らない')
  eq(rows(d, "pragma foreign_key_list('child')").map((x: any) => x[2]), ['p'], '他テーブルの FK 参照は p のまま')
  d.db.run("INSERT INTO p(a,b,c) VALUES('zz',6,'cz')")
  eq(rows(d, "select id from p where c='cz'"), [[4]], '次の id は連番どおり (欠番 3 は再利用されず 4)')
  eq(rows(d, "pragma foreign_key_list('p')").map((x: any) => x[6]), ['SET NULL'], 'FK 変更が反映')
}

console.log('6. 作り直し + テーブル名変更 + 列名変更 (トリガー・索引式・CHECK の旧名書き換え)')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  def.name = 'items'
  def.columns.find(c => c.name === 'a')!.name = 'title'
  def.columns.find(c => c.name === 'c')!.name = 'code'
  def.columns.find(c => c.name === 'b')!.type = 'INTEGER'
  const { r } = run(d, def, orig)
  console.log(toScript(r, { begin: false }).split('\n').map(l => '      | ' + l).join('\n'))
  const r2 = apply(d, def, orig)
  eq(r2.mode, 'rebuild', 'rebuild')
  eq(rows(d, 'select id,title,code from items order by id'), [[1, 'r1x', 'c1'], [2, 'r2x', 'c2']], 'データ保持')
  eq(rows(d, "select name from sqlite_master where tbl_name='items' and type in ('index','trigger') and sql is not null order by name"), [['ix_a'], ['ix_b'], ['trg1']], '索引・トリガー')
  d.db.run("INSERT INTO items(title,b,code) VALUES('n',7,'cn')")
  eq(rows(d, "select title from items where code='cn'"), [['nx']], 'トリガー本文の旧名も書き換わって動く')
  eq(rows(d, "pragma foreign_key_list('child')").map((x: any) => x[2]), ['items'], '他テーブルの FK が items を指す')
  eq(rows(d, 'select count(*) from v1'), [[3]], 'ビューも追従')
}

console.log('7. 失敗したら全部取り消す（NULL がある列を NOT NULL に）')
{
  const d = mk(`CREATE TABLE t(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO t VALUES (1,'a'),(2,NULL);`)
  const orig = loadTableDef(d, 't')
  const def = cloneDef(orig)
  def.columns[1].notNull = true
  const { r } = run(d, def, orig)
  eq(r.mode, 'rebuild', 'rebuild')
  let msg = ''
  try { applyDdl(d, r) } catch (e) { msg = String(e) }
  ok(/NOT NULL/i.test(msg), `エラー: ${msg}`)
  d.refresh()
  eq(rows(d, 'select * from t order by id'), [[1, 'a'], [2, null]], 'データが元のまま')
  eq(rows(d, "select name from sqlite_master where type='table'"), [['t']], '一時テーブルも残らない')
  eq(rows(d, 'pragma foreign_keys'), [[0]], 'PRAGMA が元に戻る')
}

console.log('8. foreign_keys=ON の環境で作り直し')
{
  const d = mk(BIG)
  d.db.run('PRAGMA foreign_keys = ON')
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  def.columns.find(c => c.name === 'b')!.type = 'INTEGER'
  const r = apply(d, def, orig)
  eq(r.mode, 'rebuild', 'rebuild')
  eq(rows(d, 'select count(*) from p'), [[2]], 'データ保持')
  eq(rows(d, 'select count(*) from child'), [[1]], '子テーブルのデータが CASCADE で消えない')
  eq(rows(d, 'pragma foreign_keys'), [[1]], 'foreign_keys が ON に戻る')
}

console.log('9. インデックス・トリガーだけの変更 → ALTER 側（作り直さない）')
{
  const d = mk(BIG)
  const orig = loadTableDef(d, 'p')
  const def = cloneDef(orig)
  def.indexes[1].unique = false
  def.indexes.push({ id: newId(), name: 'ix_new', unique: false, cols: [{ colId: def.columns[1].id, expr: '', desc: false }], where: '' })
  def.triggers[0].sql = def.triggers[0].sql.replace("'x'", "'y'")
  def.triggers.push({ id: newId(), sql: 'CREATE TRIGGER trg2 AFTER DELETE ON p BEGIN SELECT 1; END' })
  const r = apply(d, def, orig)
  eq(r.mode, 'alter', 'alter')
  eq(rows(d, "select name from sqlite_master where tbl_name='p' and type in ('index','trigger') and sql is not null order by name"), [['ix_a'], ['ix_b'], ['ix_new'], ['trg1'], ['trg2']], '一覧')
  ok(!/UNIQUE/.test(String(rows(d, "select sql from sqlite_master where name='ix_b'")[0][0])), 'ix_b が UNIQUE でなくなった')
  d.db.run("INSERT INTO p(a,b,c) VALUES('w',8,'cw')")
  eq(rows(d, "select a from p where c='cw'"), [['wy']], '変更後のトリガーが動く')
}

console.log('10. 新規テーブル（全部入り）')
{
  const d = mk('CREATE TABLE parent(id INTEGER PRIMARY KEY);')
  const def = emptyTableDef()
  def.name = 'orders'
  const u = newColumn('user_no'); u.type = 'INTEGER'; u.notNull = true; def.columns.push(u)
  const m = newColumn('memo'); m.default = "''"; m.collate = 'NOCASE'; def.columns.push(m)
  const g = newColumn('memo_len'); g.type = 'INTEGER'; g.generated = 'length(memo)'; g.genStored = false; def.columns.push(g)
  def.fks.push({ ...newFk(), cols: [u.id], refTable: 'parent', refCols: ['id'], onDelete: 'CASCADE' })
  def.uniques.push({ id: newId(), cols: [u.id, m.id] })
  def.checks.push('user_no > 0')
  def.indexes.push({ id: newId(), name: 'ix_orders_user', unique: false, cols: [{ colId: u.id, expr: '', desc: false }], where: '' })
  def.triggers.push({ id: newId(), sql: 'CREATE TRIGGER trg_o AFTER INSERT ON orders BEGIN UPDATE orders SET memo = memo || (CASE WHEN NEW.user_no > 1 THEN "!" ELSE "?" END) WHERE id = NEW.id; END' })
  const r = apply(d, def, null)
  eq(r.mode, 'create', 'create')
  d.db.run("INSERT INTO parent VALUES (1),(2)")
  d.db.run("INSERT INTO orders(user_no, memo) VALUES (2, 'x')")
  eq(rows(d, 'select id, memo, memo_len from orders'), [[1, 'x!', 2]], '動作 (生成列・トリガー)')
  let bad = ''
  try { d.db.run("INSERT INTO orders(user_no, memo) VALUES (0, 'x')") } catch (e) { bad = String(e) }
  ok(/CHECK/i.test(bad), 'CHECK が効く')
  // 再読み込みして no-change
  const back = loadTableDef(d, 'orders')
  const ctx = loadContext(d, 'orders')
  eq(buildDdl(cloneDef(back), back, ctx).mode, 'none', '読み戻して変更なし')
}

console.log('12. 特殊な列名でも落ちない / ビュー警告')
{
  const d = mk(`CREATE TABLE t(id INTEGER PRIMARY KEY, "a(b" TEXT, z TEXT); CREATE VIEW vv AS SELECT "a(b", z FROM t;`)
  const orig = loadTableDef(d, 't')
  const def = cloneDef(orig)
  def.columns = def.columns.filter(c => c.name !== 'z')
  const { r } = run(d, def, orig)
  ok(r.issues.some(i => /ビュー「vv」/.test(i.text)), 'ビューが z を使っているという警告')
  const def2 = cloneDef(orig)
  def2.columns.find(c => c.name === 'a(b')!.type = 'INTEGER'
  def2.columns = def2.columns.filter(c => c.name !== 'a(b')
  def2.columns.push(newColumn('x'))
  ok(run(d, def2, orig).r.issues.some(i => /a\(b/.test(i.text)), '括弧入りの列名でも例外にならず警告')
}

console.log('11. 検証エラー')
{
  const d = mk(BIG)
  const ctx = loadContext(d)
  const def = emptyTableDef()
  def.name = 'p'
  def.strict = true
  def.columns[0].type = 'INT'
  def.columns.push(newColumn('id')); def.columns[0].type = 'VARCHAR(10)'
  const r = buildDdl(def, null, ctx)
  const t = r.issues.filter(i => i.level === 'error').map(i => i.text).join('\n')
  ok(/すでにあります/.test(t), '同名テーブル')
  ok(/重複/.test(t), '列名重複')
  ok(/STRICT/.test(t), 'STRICT の型')
  ok(/AUTOINCREMENT/.test(t), 'AUTOINCREMENT は INTEGER のみ')
}

console.log(fails ? `\n${fails} 件 失敗` : '\n全部 OK')
process.exit(fails ? 1 : 0)
