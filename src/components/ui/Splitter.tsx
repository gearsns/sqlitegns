import { createSignal, onCleanup, type JSX } from 'solid-js'

export interface SplitterProps {
  /** vertical = 左右に分ける（境界線が縦）、horizontal = 上下に分ける（境界線が横）。m-react-splitters と同じ呼び方 */
  position: 'vertical' | 'horizontal'
  /** 一次ペイン（左 / 上）の初期サイズ。"255px" や "40%" など */
  initialSize: string
  /** 一次ペインの最小サイズ(px)。既定 0 */
  minSize?: number
  /** 二次ペイン側に最低限残すサイズ(px)。既定 0 */
  minSecondarySize?: number
  primary: JSX.Element
  secondary: JSX.Element
}

/** ドラッグで境界を動かせる 2 分割のレイアウト。m-react-splitters の置き換え */
export function Splitter(props: SplitterProps) {
  let root!: HTMLDivElement
  const [size, setSize] = createSignal(props.initialSize)
  const vertical = () => props.position === 'vertical'

  let dragging = false
  let cleanup: (() => void) | undefined

  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault()
    dragging = true
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    document.body.style.cursor = vertical() ? 'col-resize' : 'row-resize'
    document.body.style.userSelect = 'none'

    const move = (ev: PointerEvent) => {
      if (!dragging) return
      const rect = root.getBoundingClientRect()
      const total = vertical() ? rect.width : rect.height
      const handleSize = handle.getBoundingClientRect()[vertical() ? 'width' : 'height']
      const pos = vertical() ? ev.clientX - rect.left : ev.clientY - rect.top
      const max = Math.max(0, total - handleSize - (props.minSecondarySize ?? 0))
      setSize(`${Math.max(props.minSize ?? 0, Math.min(max, pos - handleSize / 2))}px`)
    }
    const up = () => {
      dragging = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      cleanup = undefined
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    cleanup = up
  }
  onCleanup(() => cleanup?.())

  return (
    <div ref={root} class={`ui-splitter ${vertical() ? 'ui-splitter-v' : 'ui-splitter-h'}`}>
      <div class="ui-splitter-pane ui-splitter-primary" style={{ 'flex-basis': size() }}>
        {props.primary}
      </div>
      <div class="ui-splitter-handle handle-bar" onPointerDown={onPointerDown} />
      <div class="ui-splitter-pane ui-splitter-secondary">{props.secondary}</div>
    </div>
  )
}
