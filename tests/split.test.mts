import { splitSql } from '../src/lib/sqlText'
let f=0; const eq=(a:any,b:any,m:string)=>{ if(JSON.stringify(a)!==JSON.stringify(b)){f++;console.log('✗',m,JSON.stringify(a))}else console.log('✓',m)}
const t=(s:string)=>splitSql(s).map(x=>x.trim()).filter(Boolean)
eq(t("select 1; select 2;"),["select 1","select 2"],'通常')
eq(t("CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=1; SELECT 2; END; select 3;"),["CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=1; SELECT 2; END","select 3"],'トリガー 1 つ')
eq(t("CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=CASE WHEN b>1 THEN 1 ELSE 2 END; SELECT 'END;'; END;\nBEGIN; select 1; COMMIT;"),["CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=CASE WHEN b>1 THEN 1 ELSE 2 END; SELECT 'END;'; END","BEGIN","select 1","COMMIT"],'CASE の入れ子・文字列・後続の BEGIN;')
eq(t("-- c\nCREATE TEMP TRIGGER y BEFORE DELETE ON t WHEN (CASE WHEN 1 THEN 1 END) BEGIN SELECT 1; END; select 9"),["-- c\nCREATE TEMP TRIGGER y BEFORE DELETE ON t WHEN (CASE WHEN 1 THEN 1 END) BEGIN SELECT 1; END","select 9"],'先頭コメント・WHEN に CASE')
eq(t("select end_date, begin_x from t; select 2"),["select end_date, begin_x from t","select 2"],'end_date は対象外')
eq(t("BEGIN; CREATE TABLE a(x); END;"),["BEGIN","CREATE TABLE a(x)","END"],'BEGIN … END (トランザクション) は従来どおり')
process.exit(f?1:0)
