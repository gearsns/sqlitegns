// Solid.js 1.x 用の SqlEditor コンポーネント。
// コア(./editor/SqlEditor)は DOM だけで動くので、「マウント後に作る・props の変化を反映する・アンマウントで destroy する」だけで包める。
// （同梱の ./SqlEditor.tsx は Solid 2.x 用だったので、CanvasTableGrid と同じ Solid 1.x 向けに書き直した）
import { createEffect, on, onCleanup, onMount, type JSX } from 'solid-js'
import { SqlEditor as Core, type SqlEditorOptions } from './index'
import { positionAfter } from './core/pos'

export type { Core as SqlEditorInstance }

export interface SqlEditorProps extends Omit<SqlEditorOptions, 'value' | 'onChange'> {
  /** 内容。外から変えるとエディタに反映される(自分の入力で変わった場合は何もしない) */
  value?: string
  onChange?: (value: string) => void
  /** Ctrl/Cmd + Enter が押されたとき */
  onSubmit?: () => void
  class?: string
  style?: JSX.CSSProperties
  /** インスタンスを受け取る(focus() / openFind() / undo() などを呼びたいとき) */
  ref?: (editor: Core) => void
}

export function SqlEditor(props: SqlEditorProps) {
  let host!: HTMLDivElement
  let editor: Core | undefined

  onMount(() => {
    editor = new Core(host, {
      value: props.value,
      provider: props.provider,
      implicitTable: props.implicitTable,
      showWhitespace: props.showWhitespace,
      tabSize: props.tabSize,
      indent: props.indent,
      fullToHalf: props.fullToHalf,
      theme: props.theme,
      // コールバックは props 経由で呼ぶので、親が差し替えても最新のものが使われる
      onChange: value => props.onChange?.(value),
      onCursorChange: cursor => props.onCursorChange?.(cursor),
    })
    props.ref?.(editor)

    // コアには実行用のショートカットが無いので、host の capture で Ctrl/Cmd+Enter を先に拾う
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && props.onSubmit) {
        event.preventDefault()
        event.stopPropagation()
        props.onSubmit()
      }
    }
    host.addEventListener('keydown', onKeyDown, true)

    onCleanup(() => {
      host.removeEventListener('keydown', onKeyDown, true)
      editor?.destroy()
      editor = undefined
    })
  })

  // 外から value が変わったときだけ反映する(defer: 初回はコンストラクタで渡し済み)
  createEffect(
    on(
      () => props.value,
      value => {
        if (editor && value !== undefined && value !== editor.getValue()) editor.setValue(value)
      },
      { defer: true },
    ),
  )
  // 取得元(provider)を変えたときはキャッシュを取り直す。他のオプションとは別の effect にして、無関係な変更で取り直さないようにする
  createEffect(
    on(
      () => props.provider,
      provider => {
        editor?.setOptions({ provider })
      },
      { defer: true },
    ),
  )
  // Edit 画面で入力したテーブル名が変わったとき(補完・色分けの対象を切り替える)
  createEffect(
    on(
      () => props.implicitTable,
      implicitTable => {
        editor?.setOptions({ implicitTable })
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => [props.showWhitespace, props.tabSize, props.indent, props.fullToHalf, props.theme] as const,
      ([showWhitespace, tabSize, indent, fullToHalf, theme]) => {
        editor?.setOptions({ showWhitespace, tabSize, indent, fullToHalf, theme })
      },
      { defer: true },
    ),
  )

  // 大きさは class / style で指定する(親の高さに合わせるなら height: 100% など)
  return <div ref={host} class={props.class} style={props.style} />
}

/**
 * 選択範囲を `begin` + 選択文字列 + `end` に置き換える。カーソルは選択文字列の直後（end の手前）に置く。
 * 選択がなければカーソル位置に begin + end を入れて、その間にカーソルを置く。
 * （Monaco 版 MonacoSQLEditor の insertText(text_begin, text_end) 相当。COMMENT / MAXNUM ボタンなどが使う）
 */
export function insertAroundSelection(editor: Core, begin = '', end = '') {
  const { buffer } = editor
  const selected = buffer.selectedText()
  const [start] = buffer.selection()
  buffer.insert(begin + selected + end)
  editor.setCursor(positionAfter(start, begin + selected))
  editor.focus()
}
