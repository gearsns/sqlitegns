import { createMemo } from 'solid-js'
import hljs from 'highlight.js/lib/core'
import highlightSql from 'highlight.js/lib/languages/sql'
import './SqlCode.css'

hljs.registerLanguage('sql', highlightSql)

/** シンタックスハイライト付きの SQL 表示（highlight.js が HTML エスケープ済みの文字列を返す） */
export function SqlCode(props: { sql: string }) {
  const html = createMemo(() => hljs.highlight(props.sql, { language: 'sql', ignoreIllegals: true }).value)
  return (
    <pre class="sql-code">
      <code class="hljs language-sql" innerHTML={html()} />
    </pre>
  )
}
