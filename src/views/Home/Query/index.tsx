import { createSignal, For, Match, Switch } from 'solid-js'
import { Icon, type IconName } from '../../../components/ui/Icon'
import type { SqlEditorInstance } from '../../../components/sql-editor/SqlEditor'
import Query from './query'
import Edit from './edit'
import Memo from '../Memo'
import './index.css'

export interface QueryAreaApi {
  /** sql を渡すと、その SQL を入れた状態でタブを開く（実行はしない） */
  addQuery: (sql?: string, title?: string) => void
  /** tableName を渡すと、テーブル名を入れた状態でタブを開く（検索はしない） */
  addEdit: (tableName?: string) => void
  /** 表示中のタブの SQL エディタに、カーソル位置へテキストを挿入する。タブが無ければ、そのテキストを入れた Query タブを開く */
  insertText: (text: string) => void
  /** Memo タブを開く（既に開いていれば、そのタブを表示する） */
  openMemo: () => void
}

interface Tab {
  key: string
  kind: 'query' | 'edit' | 'memo'
  /** タブ名に添える名前（テーブル名） */
  title?: string
  /** 開いた直後に使う値（Query: SQL / Edit: テーブル名） */
  initial?: string
}

const TAB_LABEL: Record<Tab['kind'], string> = { query: 'Query', edit: 'Edit', memo: 'Memo' }
const TAB_ICON = { query: 'console', edit: 'edit', memo: 'note' } as const satisfies Record<Tab['kind'], IconName>

/** Query / Edit / Memo のタブ領域。閉じるまでタブの中身は作ったまま（非表示にするだけ）で、結果や入力を保つ */
export default function QueryArea(props: { ref?: (api: QueryAreaApi) => void }) {
  const [tabs, setTabs] = createSignal<Tab[]>([])
  const [activeKey, setActiveKey] = createSignal<string | undefined>()
  let seq = 0
  // タブごとの SQL エディタ（insertText の宛先を探すため）
  const editors = new Map<string, SqlEditorInstance>()

  const add = (kind: Tab['kind'], initial?: string, title?: string) => {
    const key = `newTab${seq++}`
    setTabs(list => [...list, { key, kind, initial, title }])
    setActiveKey(key)
  }

  const remove = (targetKey: string) => {
    const list = tabs()
    const targetIndex = list.findIndex(tab => tab.key === targetKey)
    const next = list.filter(tab => tab.key !== targetKey)
    editors.delete(targetKey)
    if (targetKey === activeKey()) {
      setActiveKey(next.length ? next[targetIndex === next.length ? targetIndex - 1 : targetIndex].key : undefined)
    }
    setTabs(next)
  }

  const openMemo = () => {
    const existing = tabs().find(tab => tab.kind === 'memo')
    if (existing) setActiveKey(existing.key)
    else add('memo')
  }

  props.ref?.({
    addQuery: (sql, title) => add('query', sql, title),
    addEdit: tableName => add('edit', tableName, tableName),
    insertText: text => {
      const key = activeKey()
      const editor = key ? editors.get(key) : undefined
      if (editor) editor.insertText(text)
      else add('query', text)
    },
    openMemo,
  })

  return (
    <div class="ui-tabs">
      <ul class="ui-tabs-nav" role="tablist">
        <For each={tabs()}>
          {tab => (
            <li class="ui-tab" classList={{ 'ui-tab-active': tab.key === activeKey() }} role="tab" onClick={() => setActiveKey(tab.key)}>
              <Icon name={TAB_ICON[tab.kind]} />
              <span class="ui-tab-label">{tab.title ? `${TAB_LABEL[tab.kind]}: ${tab.title}` : TAB_LABEL[tab.kind]}</span>
              <span
                class="ui-tab-close"
                title="Close"
                onClick={e => {
                  e.stopPropagation()
                  remove(tab.key)
                }}
              >
                <Icon name="close" size={12} />
              </span>
            </li>
          )}
        </For>
      </ul>
      <div class="ui-tabs-body">
        <For each={tabs()}>
          {tab => (
            <div class="ui-tab-pane" style={{ display: tab.key === activeKey() ? 'block' : 'none' }}>
              <Switch>
                <Match when={tab.kind === 'query'}>
                  <Query initialSql={tab.initial} onEditor={e => editors.set(tab.key, e)} />
                </Match>
                <Match when={tab.kind === 'edit'}>
                  <Edit initialTable={tab.initial} onEditor={e => editors.set(tab.key, e)} />
                </Match>
                <Match when={tab.kind === 'memo'}>
                  <Memo onOpenQuery={sql => add('query', sql)} />
                </Match>
              </Switch>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
