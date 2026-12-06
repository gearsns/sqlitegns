import { createSignal, For } from 'solid-js'

interface ToastItem {
  id: number
  type: 'success' | 'error' | 'info'
  text: string
}

const [items, setItems] = createSignal<ToastItem[]>([])
let seq = 0

function push(type: ToastItem['type'], text: string, ms = 3000) {
  const id = ++seq
  setItems(list => [...list, { id, type, text }])
  setTimeout(() => setItems(list => list.filter(item => item.id !== id)), ms)
}

/** antd の message 相当 */
export const message = {
  success: (text: string) => push('success', text),
  error: (text: string) => push('error', text, 5000),
  info: (text: string) => push('info', text),
}

/** アプリのルートに 1 つだけ置く */
export function ToastHost() {
  return (
    <div class="ui-toast-host">
      <For each={items()}>{item => <div class={`ui-toast ui-toast-${item.type}`}>{item.text}</div>}</For>
    </div>
  )
}
