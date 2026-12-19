import { createMemo, createSignal, For, Show } from 'solid-js'
import { message } from '../../../components/ui/toast'
import type Database from '../../../lib/database'
import { buildSchemaSql, type SchemaChange, type SchemaDiff, type SchemaKind, type SchemaTarget } from '../../../lib/schemaDiff'

const TARGET_LABEL: Record<SchemaTarget, string> = {
  table: 'テーブル',
  column: '列',
  order: '列の順序',
  pk: '主キー',
  fk: '外部キー',
  unique: 'UNIQUE',
  check: 'CHECK',
  option: 'オプション',
  index: 'インデックス',
  trigger: 'トリガー',
  view: 'ビュー',
}
const KIND_LABEL: Record<SchemaKind, string> = { onlyA: 'A のみ', onlyB: 'B のみ', diff: '違い' }

/** SQL を画面に出す文字数の上限（コピー・保存・Query への受け渡しは全文） */
const SQL_VIEW_MAX = 200_000

interface Group {
  name: string
  /** テーブル全体が片方にしかないか */
  whole?: SchemaKind
  error?: string
  changes: SchemaChange[]
}

export interface SchemaPaneProps {
  a: Database
  b: Database
  schema: SchemaDiff
  swapped: boolean
  sourceName: string
  targetName: string
  onOpenQuery: (sql: string) => void
}

/** スキーマ（DDL）の差分。サマリの一覧と、スキーマを合わせる SQL（DDL エディタと同じ ALTER / 作り直しの判定） */
export default function SchemaPane(props: SchemaPaneProps) {
  const [begin, setBegin] = createSignal(true)
  const options = (withBegin: boolean) => ({ swapped: props.swapped, sourceName: props.sourceName, targetName: props.targetName, begin: withBegin })
  const result = createMemo(() => buildSchemaSql(props.a, props.b, props.schema, options(begin())))
  const shown = () => (result().sql.length > SQL_VIEW_MAX ? result().sql.slice(0, SQL_VIEW_MAX) + '\n-- …（表示はここまで。コピー・保存では全文が対象です）' : result().sql)

  const groups = createMemo<Group[]>(() => {
    const out: Group[] = []
    for (const t of props.schema.tables) {
      if (t.status === 'same') continue
      out.push({ name: t.name, whole: t.status === 'onlyA' || t.status === 'onlyB' ? (t.status as SchemaKind) : undefined, error: t.error, changes: t.status === 'onlyA' || t.status === 'onlyB' ? [] : t.changes })
    }
    const views = props.schema.views.filter(v => v.status !== 'same')
    if (views.length) out.push({ name: 'ビュー', changes: views.map(v => ({ kind: v.status as SchemaKind, target: 'view' as const, name: v.name, detail: v.status === 'diff' ? '定義が違います' : '' })) })
    return out
  })

  const counts = createMemo(() => {
    const c = { onlyA: 0, onlyB: 0, diff: 0 }
    for (const t of props.schema.tables) {
      if (t.status === 'onlyA') c.onlyA++
      else if (t.status === 'onlyB') c.onlyB++
      else for (const x of t.changes) c[x.kind]++
    }
    for (const v of props.schema.views) if (v.status !== 'same') c[v.status as SchemaKind]++
    return c
  })

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result().sql)
      message.success('SQL をコピーしました')
    } catch (err) {
      message.error(`コピーできませんでした。${err}`)
    }
  }
  const save = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([result().sql], { type: 'text/plain;charset=utf-8' }))
    a.download = `schema_${props.sourceName.replace(/\.[^.]*$/, '')}_to_${props.targetName.replace(/\.[^.]*$/, '')}.sql`
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div class="diff-schema">
      <Show when={props.schema.total > 0} fallback={<div class="diff-empty diff-muted">スキーマ（列・型・制約・インデックス・トリガー・ビュー）の差はありません</div>}>
        <div class="diff-schema-sum">
          <span class="diff-sc-kind diff-sc-onlyA">A のみ {counts().onlyA}</span>
          <span class="diff-sc-kind diff-sc-onlyB">B のみ {counts().onlyB}</span>
          <span class="diff-sc-kind diff-sc-diff">違い {counts().diff}</span>
          <span class="diff-muted">　A のみ = A にだけある / B のみ = B にだけある / 違い = 両方にあるが中身が違う（A → B の順で表示）</span>
        </div>
        <div class="diff-schema-list">
          <For each={groups()}>
            {g => (
              <div class="diff-sc-group">
                <div class="diff-sc-title">
                  <b>{g.name}</b>
                  <Show when={g.whole}>{k => <span class={`diff-sc-kind diff-sc-${k()}`}>{k() === 'onlyA' ? 'A のみのテーブル' : 'B のみのテーブル'}</span>}</Show>
                  <Show when={g.error}>
                    <span class="diff-tag diff-tag-error">エラー</span>
                    <span class="diff-muted">{g.error}</span>
                  </Show>
                </div>
                <For each={g.changes}>
                  {c => (
                    <div class="diff-sc-row">
                      <span class={`diff-sc-kind diff-sc-${c.kind}`}>{KIND_LABEL[c.kind]}</span>
                      <span class="diff-sc-target">{TARGET_LABEL[c.target]}</span>
                      <Show when={c.name}>
                        <b>{c.name}</b>
                      </Show>
                      <Show when={c.detail}>
                        <span class="diff-muted diff-sc-detail">{c.detail}</span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div class="diff-schema-sql">
        <div class="diff-sql-bar">
          <b>スキーマを合わせる SQL</b>
          <button class="ui-btn" onClick={() => void copy()}>
            コピー
          </button>
          <button class="ui-btn" onClick={save}>
            .sql を保存
          </button>
          <button
            class="ui-btn ui-btn-primary"
            disabled={props.swapped}
            title={props.swapped ? '向きを入れ替えている間は B 向けの SQL です。いま開いている DB（A）には実行できません' : 'BEGIN を除いた SQL を新しい Query タブに開きます（末尾の COMMIT; を実行すると確定します）'}
            onClick={() => props.onOpenQuery(buildSchemaSql(props.a, props.b, props.schema, options(false)).sql)}
          >
            Query で開く
          </button>
          <label class="diff-check">
            <input type="checkbox" checked={begin()} onChange={e => setBegin(e.currentTarget.checked)} /> BEGIN; を付ける
          </label>
          <Show when={result().rebuilds.length > 0}>
            <span class="diff-muted">作り直し: {result().rebuilds.join(', ')}</span>
          </Show>
        </div>
        <div class="diff-muted diff-schema-note">
          行のデータは対象外です。列を追加した場合、その列の値は入りません（実行後にもう一度 Compare DB を開くと、行の差分に出ます）。A のみ / B のみのテーブルの DROP は、コメントで出します。
        </div>
        <Show when={result().issues.length > 0}>
          <div class="diff-warn diff-schema-issues">
            <For each={result().issues}>{i => <div>{i.level === 'error' ? '【エラー】' : '注意:'} {i.table}: {i.text}</div>}</For>
          </div>
        </Show>
        <textarea class="diff-sql-text" readOnly spellcheck={false} value={shown()} />
      </div>
    </div>
  )
}
