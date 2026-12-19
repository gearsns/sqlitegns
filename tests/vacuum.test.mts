import initSqlJs from 'sql.js'
import { sizeInfo, vacuum, formatBytes } from '../src/lib/vacuum'
let f=0; const eq=(a:any,b:any,m:string)=>{ if(JSON.stringify(a)!==JSON.stringify(b)){f++;console.log('✗',m,JSON.stringify(a),'!=',JSON.stringify(b))}else console.log('✓',m)}
const ok=(c:boolean,m:string)=>eq(!!c,true,m)

const SQL = await initSqlJs()
const db = new SQL.Database()
db.run('create table a(x text)')                              // 主キー無し（ROWID で行を特定）
db.run('create table b(id integer primary key, y text)')      // INTEGER PRIMARY KEY（= ROWID の別名）
db.run('begin')
for (let i = 0; i < 3000; i++) { db.run('insert into a values (?)', ['x'.repeat(200) + i]); db.run('insert into b(y) values (?)', ['y' + i]) }
db.run('commit')

const full = sizeInfo(db)
eq(full.bytes, full.pageSize * full.pageCount, 'bytes = pageSize × pageCount')
eq(full.freePages, 0, '削除前は空きページ無し')

db.run('delete from a where rowid <= 2500')
const holes = sizeInfo(db)
ok(holes.freePages > 0, '削除すると空きページができる')
eq(holes.reclaimableBytes, holes.pageSize * holes.freePages, '減らせる見込み = 空きページ分')
eq(holes.bytes, full.bytes, '削除しただけではサイズは変わらない')

const before = db.exec('select count(*), sum(length(x)) from a')[0].values[0]
const bBefore = db.exec('select * from b order by id')[0].values
const r = vacuum(db)
ok(r.after.bytes < r.before.bytes, 'VACUUM でサイズが小さくなる')
eq(r.after.freePages, 0, 'VACUUM 後は空きページ無し')
eq(r.before.bytes, holes.bytes, 'before は実行前のサイズ')
eq(db.exec('select count(*), sum(length(x)) from a')[0].values[0], before, 'データの内容は変わらない')
eq(db.exec('select * from b order by id')[0].values, bBefore, 'INTEGER PRIMARY KEY の値は変わらない')
eq(db.exec('pragma integrity_check')[0].values[0][0], 'ok', 'integrity_check が ok')

// 主キーの無いテーブルの ROWID は振り直される（ダイアログの注意書きの根拠）
eq(db.exec('select min(rowid), max(rowid) from a')[0].values[0], [1, 500], '主キー無しテーブルの ROWID は 1 から振り直される')

// トランザクションの中では失敗する（Query 画面に直接書いた場合）
db.run('begin immediate transaction')
let msg = ''
try { vacuum(db) } catch (e) { msg = String(e) }
db.run('rollback')
ok(/cannot VACUUM from within a transaction/i.test(msg), 'トランザクション内の VACUUM はエラー: ' + msg)
// 失敗しても DB は使える
eq(db.exec('select count(*) from a')[0].values[0][0], 500, '失敗後も DB は使える')

// 設定が残るか / 空の DB
db.run('pragma foreign_keys=on'); vacuum(db)
eq(db.exec('pragma foreign_keys')[0].values[0][0], 1, 'foreign_keys の設定は VACUUM 後も残る')
const empty = new SQL.Database(); vacuum(empty); ok(true, '空の DB でも VACUUM できる')

eq(formatBytes(0), '0 B', 'formatBytes 0'); eq(formatBytes(1023), '1023 B', 'formatBytes 1023')
eq(formatBytes(1536), '1.5 KB', 'formatBytes 1.5KB'); eq(formatBytes(5 * 1024 * 1024), '5.0 MB', 'formatBytes MB'); eq(formatBytes(200 * 1024), '200 KB', 'formatBytes 3桁')
process.exit(f?1:0)
