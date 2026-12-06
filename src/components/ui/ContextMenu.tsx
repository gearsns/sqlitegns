import { createSignal, For, onCleanup, onMount, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'

export interface ContextMenuItem {
  key: string
  label: JSX.Element
  icon?: JSX.Element
}

export interface ContextMenuProps {
  /** 表示位置（画面座標。MouseEvent の clientX / clientY） */
  x: number
  y: number
  items: ContextMenuItem[]
  onSelect: (key: string) => void
  onClose: () => void
}

/** 右クリックで出す小さなポップアップメニュー。外側クリック・Esc・スクロール・リサイズで閉じる */
export function ContextMenu(props: ContextMenuProps) {
  let root!: HTMLUListElement
  const [pos, setPos] = createSignal({ x: props.x, y: props.y })

  onMount(() => {
    // 画面の外にはみ出さないよう、表示後の大きさを見て位置を直す
    const rect = root.getBoundingClientRect()
    setPos({
      x: Math.max(0, Math.min(props.x, window.innerWidth - rect.width - 4)),
      y: Math.max(0, Math.min(props.y, window.innerHeight - rect.height - 4)),
    })

    const onPointerDown = (e: PointerEvent) => {
      if (!root.contains(e.target as Node)) props.onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose()
    }
    const close = () => props.onClose()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    onCleanup(() => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    })
  })

  return (
    <Portal>
      <ul
        ref={root}
        class="ui-contextmenu"
        role="menu"
        style={{ left: `${pos().x}px`, top: `${pos().y}px` }}
        onContextMenu={e => e.preventDefault()}
      >
        <For each={props.items}>
          {item => (
            <li
              class="ui-contextmenu-item"
              role="menuitem"
              onClick={() => {
                props.onSelect(item.key)
                props.onClose()
              }}
            >
              {item.icon ? <span class="ui-menu-icon">{item.icon}</span> : null}
              <span class="ui-menu-label">{item.label}</span>
            </li>
          )}
        </For>
      </ul>
    </Portal>
  )
}
