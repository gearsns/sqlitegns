import { createSignal, For, Show } from 'solid-js'

export interface AutoCompleteProps {
  value: string
  options: string[]
  placeholder?: string
  /** 入力が変わった、または候補を選んだ */
  onChange: (value: string) => void
  /** 入力中の文字で候補を絞り込みたいとき（文字が変わるたびに呼ばれる） */
  onSearch?: (text: string) => void
  /** Enter または Search ボタン */
  onSubmit?: () => void
  buttonText?: string
}

/** テーブル名の入力欄: 候補のドロップダウン + Search ボタン（antd の AutoComplete + Input.Search 相当） */
export function AutoComplete(props: AutoCompleteProps) {
  const [open, setOpen] = createSignal(false)
  const [active, setActive] = createSignal(-1)

  const select = (value: string) => {
    props.onChange(value)
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive(i => Math.min(props.options.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(i => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      if (open() && active() >= 0 && props.options[active()] !== undefined) {
        e.preventDefault()
        select(props.options[active()])
      } else {
        setOpen(false)
        props.onSubmit?.()
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div class="ui-autocomplete">
      <span class="ui-input-addon">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      </span>
      <input
        class="ui-input"
        value={props.value}
        placeholder={props.placeholder}
        onInput={e => {
          props.onChange(e.currentTarget.value)
          props.onSearch?.(e.currentTarget.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => {
          props.onSearch?.(props.value)
          setOpen(true)
        }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
      />
      <button class="ui-btn ui-btn-primary ui-input-button" onClick={() => props.onSubmit?.()}>
        {props.buttonText ?? 'Search'}
      </button>
      <Show when={open() && props.options.length > 0}>
        <ul class="ui-autocomplete-list">
          <For each={props.options}>
            {(option, i) => (
              <li
                classList={{ 'ui-autocomplete-active': i() === active() }}
                // blur より先に選択を確定させる
                onMouseDown={e => {
                  e.preventDefault()
                  select(option)
                }}
              >
                {option}
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}
