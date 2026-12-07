import { createSignal, For, Show, type JSX } from 'solid-js'
import { Icon } from './Icon'

export interface MenuItem {
  key: string
  label: JSX.Element
  icon?: JSX.Element
  children?: MenuItem[]
  /** SQL エディタへ貼り付けるテキスト。指定すると、ダブルクリックとドラッグで取り出せる */
  text?: string
  /** Shift を押しながら取り出したときのテキスト（例: テーブル名つきのカラム名）。省略時は text */
  altText?: string
}

export interface MenuProps {
  items: MenuItem[]
  /** 最初から開いておくサブメニューの key */
  defaultOpenKeys?: string[]
  onClick?: (key: string) => void
  /** 項目を右クリックしたとき。渡すとブラウザ標準のメニューは出さない */
  onContextMenu?: (key: string, e: MouseEvent) => void
  /** text を持つ項目をダブルクリックしたとき */
  onItemDoubleClick?: (item: MenuItem, e: MouseEvent) => void
}

/** antd の <Menu mode="inline"> 相当（サブメニューの開閉と、項目クリックの通知だけ） */
export function Menu(props: MenuProps) {
  const [open, setOpen] = createSignal(new Set(props.defaultOpenKeys ?? []))
  const toggle = (key: string) =>
    setOpen(prev => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const handleContextMenu = (key: string, e: MouseEvent) => {
    if (!props.onContextMenu) return
    e.preventDefault()
    props.onContextMenu(key, e)
  }

  /** text を持つ項目は、ドラッグでエディタへ落とせる（text/plain で渡すので、入力欄など他の場所にも落とせる） */
  const textProps = (item: MenuItem): JSX.HTMLAttributes<HTMLDivElement> => ({
    draggable: !!item.text,
    onDragStart: (e: DragEvent) => {
      if (!item.text || !e.dataTransfer) return
      e.dataTransfer.setData('text/plain', e.shiftKey && item.altText ? item.altText : item.text)
      e.dataTransfer.effectAllowed = 'copy'
    },
    onDblClick: (e: MouseEvent) => {
      if (item.text) props.onItemDoubleClick?.(item, e)
    },
  })

  const renderItems = (items: MenuItem[], depth: number): JSX.Element => (
    <For each={items}>
      {item => (
        <li class="ui-menu-li">
          <Show
            when={item.children}
            fallback={
              <div class="ui-menu-item" style={{ 'padding-left': `${12 + depth * 20}px` }} onClick={() => props.onClick?.(item.key)} onContextMenu={e => handleContextMenu(item.key, e)} {...textProps(item)}>
                <Show when={item.icon}>
                  <span class="ui-menu-icon">{item.icon}</span>
                </Show>
                <span class="ui-menu-label">{item.label}</span>
              </div>
            }
          >
            {children => (
              <>
                <div class="ui-menu-item ui-menu-submenu-title" style={{ 'padding-left': `${12 + depth * 20}px` }} onClick={() => toggle(item.key)} onContextMenu={e => handleContextMenu(item.key, e)} {...textProps(item)}>
                  <Show when={item.icon}>
                    <span class="ui-menu-icon">{item.icon}</span>
                  </Show>
                  <span class="ui-menu-label">{item.label}</span>
                  <span class="ui-menu-arrow" classList={{ 'ui-menu-arrow-open': open().has(item.key) }}>
                    <Icon name="chevron" size={12} />
                  </span>
                </div>
                <Show when={open().has(item.key)}>
                  <ul class="ui-menu ui-menu-sub">{renderItems(children(), depth + 1)}</ul>
                </Show>
              </>
            )}
          </Show>
        </li>
      )}
    </For>
  )

  return <ul class="ui-menu">{renderItems(props.items, 0)}</ul>
}
