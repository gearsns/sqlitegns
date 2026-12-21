import { parseComment, quoteIdentifier, rowsLabel, statementVerb } from '../src/lib/sqlText'
let f=0; const eq=(a:any,b:any,m:string)=>{ if(JSON.stringify(a)!==JSON.stringify(b)){f++;console.log('✗',m,JSON.stringify(a))}else console.log('✓',m)}
eq(parseComment('select 1'),null,'SQL はコメントではない')
eq(parseComment('#searchmax=10')?.option,{key:'searchmax',value:'10'},'#searchmax')
eq(parseComment('REM memo')?.text,' memo','REM')
eq(statementVerb('insert into t values(1)'),'Inserted','INSERT')
eq(statementVerb('update t set a=1'),'Updated','UPDATE')
eq(statementVerb('delete from t'),'Deleted','DELETE')
eq(statementVerb('with x as (select 1) delete from t'),'Deleted','WITH 句つき')
eq([0,1,2].map(rowsLabel),['no rows','1 row','2 rows'],'件数の表記')
eq(quoteIdentifier('user_1'),'user_1','普通の名前はそのまま')
eq(quoteIdentifier('order'),'"order"','予約語')
eq(quoteIdentifier('a "b"'),'"a ""b"""','空白と「"」')
process.exit(f?1:0)
