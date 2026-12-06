// エディタのテキストを「;」区切りの文に分け、コメント文を判別する。Query / Edit 共通。

const SPLIT_RE = /(^\s*REM(?:\n|\s.*?(?:\n|$)))|('(?:\.|(?:\')|[^\''\n])*')|("(?:\.|(?:\")|[^\""\n])*")|;/gi

/** 文字列リテラルの中の「;」は区切りにせず、先頭の REM 行は「#コメント」に変えて分割する */
export function splitSql(text: string): string[] {
  return text
    .replace(SPLIT_RE, (match, rem) => {
      if (match == ';') {
        return '\0'
      } else if (rem) {
        return `#${match.trimEnd()}\0`
      }
      return match
    })
    .split('\0')
}

export interface ParsedComment {
  /** 「#」「REM」を除いたコメント本文 */
  text: string
  /** 「#searchmax=100」のような設定（小文字のキー） */
  option?: { key: string; value: string }
}

/** コメント文（#... または REM ...）なら中身を返す。通常の SQL なら null */
export function parseComment(sql: string): ParsedComment | null {
  const m = /^\s*(?:#|REM)([\s\S]*)/i.exec(sql)
  if (!m) return null
  const m1 = /^(.*?)=(.*)$/.exec(m[1])
  return {
    text: m[1],
    option: m1 ? { key: m1[1].toLowerCase(), value: m1[2] } : undefined,
  }
}

/**
 * INSERT/UPDATE/DELETE などの結果メッセージ用に、文の種類を判定する。
 * WITH 句があるときは、文字列リテラルと括弧の中を取り除いてから本体を見る。
 */
export function statementVerb(sql: string): 'Inserted' | 'Updated' | 'Deleted' | 'Replaced' | 'Done' {
  let checkSql = sql
  if (/\s*WITH/i.test(checkSql)) {
    let inString = false
    let arr: string[] = []
    for (const c of checkSql) {
      if (c === "'") {
        inString = !inString
        continue
      }
      if (inString) continue
      arr.push(c)
    }
    checkSql = arr.join('')
    let brackets = 0
    arr = []
    for (const c of checkSql) {
      if (c === '(') {
        ++brackets
        continue
      }
      if (c === ')') {
        --brackets
        continue
      }
      if (brackets <= 0) arr.push(c)
    }
    checkSql = arr.join('').replace(/\s*WITH\s+(.+?)\s+AS(\s|,)\s+/i, '')
  }
  if (/\s*INSERT/i.test(checkSql)) return 'Inserted'
  if (/\s*UPDATE/i.test(checkSql)) return 'Updated'
  if (/\s*DELETE/i.test(checkSql)) return 'Deleted'
  if (/\s*REPLACE/i.test(checkSql)) return 'Replaced'
  return 'Done'
}

export function rowsLabel(num: number): string {
  if (num === 0) return 'no rows'
  if (num === 1) return '1 row'
  return `${num} rows`
}

// SQLite の予約語。名前がこれと一致するときは、普通の英数字だけでもクォートしないと SQL が壊れる
const SQLITE_KEYWORDS = new Set(
  `ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK
COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT
DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER
FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER
INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS
OF OFFSET ON OR ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP
REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO
TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT`.split(/\s+/),
)

/**
 * テーブル名・カラム名を SQL に埋め込むための形にする。
 * 普通の名前（英数字と _ だけで、予約語でない）はそのまま返し、空白・記号・予約語などのときだけ "..." で囲む（中の " は "" にする）
 */
export function quoteIdentifier(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !SQLITE_KEYWORDS.has(name.toUpperCase())) return name
  return `"${name.replace(/"/g, '""')}"`
}
