// エディタのテキストを「;」区切りの文に分け、コメント文を判別する。Query / Edit 共通。

// 文を区切るために、左から順に拾うもの。上にあるものほど優先する（同じ位置から始まる場合）。
//   rem   … 行頭の REM（行末まで）
//   hash  … # から行末まで（#> は PostgreSQL の演算子なので除く。エディタの色分けと同じ）
//   keep  … -- の行コメント / /* */ / 文字列リテラル。中の「;」「#」は何もせず、そのまま文に残す
//   semi  … 文の区切り「;」
//   word  … BEGIN / END / CASE（CREATE TRIGGER の本文 BEGIN … END の中の「;」を、区切りにしないため）
// 文字列リテラルの「''」は 1 文字の「'」。1 行の中で閉じたものだけを対象にする（ダブルクォートも同様）。
// 以前は「'」1 つだけでも文字列の途中として許していたため、同じ行に文字列を含む文を 2 つ書くと、
// 最初の「'」から行の最後の「'」までが 1 つの文字列になり、間の「;」で分割されなかった。
const TOKEN_RE = new RegExp(
  [
    String.raw`(?<rem>^[ \t]*REM(?=\s|$).*)`,
    String.raw`(?<hash>#(?!>).*)`,
    String.raw`(?<keep>--.*|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|'(?:''|[^'\n])*'|"(?:""|[^"\n])*")`,
    String.raw`(?<semi>;)`,
    // CREATE TRIGGER の本文（BEGIN … END）の中の「;」で切らないために、BEGIN / END / CASE を拾う
    String.raw`(?<word>\b(?:BEGIN|END|CASE)\b)`,
  ].join('|'),
  'gim',
)

/** CREATE [TEMP] TRIGGER で始まる文か（先頭のコメントは読み飛ばす） */
const CREATE_TRIGGER_RE = /^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i

/**
 * エディタのテキストを「;」区切りの文に分ける。
 * - 文字列リテラル・/* *\/・-- コメントの中の「;」は区切りにしない。
 * - 「#」と行頭の「REM」は行末までのコメント。文と文のあいだにあれば 1 つのコメント文にし、
 *   文の途中（SELECT a, # 説明 ⏎ b …）にあれば捨てる。コメントの行末の「;」は取り除く。
 */
export function splitSql(text: string): string[] {
  const statements: string[] = []
  let current = ''
  let last = 0

  // CREATE TRIGGER の本文の状態。none: 対象外 / body: BEGIN の中（caseDepth は CASE … END の入れ子） / closed: END を過ぎ、次の「;」で文が終わる
  let trigger: 'none' | 'body' | 'closed' = 'none'
  let caseDepth = 0

  for (const match of text.matchAll(TOKEN_RE)) {
    current += text.slice(last, match.index)
    last = match.index + match[0].length
    const { rem, hash, semi, word } = match.groups!

    if (word !== undefined) {
      const w = word.toUpperCase()
      if (trigger === 'none') {
        if (w === 'BEGIN' && CREATE_TRIGGER_RE.test(current)) {
          trigger = 'body'
          caseDepth = 0
        }
      } else if (trigger === 'body') {
        if (w === 'CASE') caseDepth++
        else if (w === 'END') {
          if (caseDepth > 0) caseDepth--
          else trigger = 'closed'
        }
      }
      current += match[0]
    } else if (semi !== undefined) {
      if (trigger === 'body') {
        current += match[0]
      } else {
        statements.push(current)
        current = ''
        trigger = 'none'
      }
    } else if (rem !== undefined || hash !== undefined) {
      if (current.trim() === '') {
        statements.push(match[0].trim().replace(/[\s;]+$/, ''))
        current = ''
      }
    } else {
      current += match[0]
    }
  }
  statements.push(current + text.slice(last))
  return statements
}

export interface ParsedComment {
  /** 「#」「REM」を除いたコメント本文 */
  text: string
  /** 「#searchmax=100」のような設定（小文字のキー） */
  option?: { key: string; value: string }
}

/** コメント文（#... または REM ...）なら中身を返す。通常の SQL なら null */
export function parseComment(sql: string): ParsedComment | null {
  const m = /^\s*(?:#|REM\b)([\s\S]*)/i.exec(sql)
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
