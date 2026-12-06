import { createSignal, For, Show } from 'solid-js'
import { Icon } from '../../../components/ui/Icon'
import Query from './query'
import Edit from './edit'
import './index.css'

export interface QueryAreaApi {
  addQuery: () => void
  addEdit: () => void
}

interface Tab {
  key: string
  kind: 'query' | 'edit'
}

/** Query / Edit のタブ領域。閉じるまでタブの中身は作ったまま（非表示にするだけ）で、結果や入力を保つ */
export default function QueryArea(props: { ref?: (api: QueryAreaApi) => void }) {
  const [tabs, setTabs] = createSignal<Tab[]>([])
  const [activeKey, setActiveKey] = createSignal<string | undefined>()
  let seq = 0

  const add = (kind: Tab['kind']) => {
    const key = `newTab${seq++}`
    setTabs(list => [...list, { key, kind }])
    setActiveKey(key)
  }

  const remove = (targetKey: string) => {
    const list = tabs()
    const targetIndex = list.findIndex(tab => tab.key === targetKey)
    const next = list.filter(tab => tab.key !== targetKey)
    if (targetKey === activeKey()) {
      setActiveKey(next.length ? next[targetIndex === next.length ? targetIndex - 1 : targetIndex].key : undefined)
    }
    setTabs(next)
  }

  props.ref?.({ addQuery: () => add('query'), addEdit: () => add('edit') })

  return (
    <div class="ui-tabs">
      <ul class="ui-tabs-nav" role="tablist">
        <For each={tabs()}>
          {tab => (
            <li class="ui-tab" classList={{ 'ui-tab-active': tab.key === activeKey() }} role="tab" onClick={() => setActiveKey(tab.key)}>
              <Icon name={tab.kind === 'query' ? 'console' : 'edit'} />
              {tab.kind === 'query' ? 'Query' : 'Edit'}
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
              <Show when={tab.kind === 'query'} fallback={<Edit />}>
                <Query />
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
