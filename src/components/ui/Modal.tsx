import { Show, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'

export interface ModalProps {
  open: boolean
  title: JSX.Element
  confirmLoading?: boolean
  okText?: string
  cancelText?: string
  /** ダイアログの幅（既定は 416px） */
  width?: string
  okDisabled?: boolean
  /** true なら、キャンセルボタンを出さない（「閉じる」だけのダイアログ用） */
  hideCancel?: boolean
  /** false なら、枠の外をクリックしても閉じない（既定は true） */
  maskClosable?: boolean
  onOk: () => void
  onCancel: () => void
  children?: JSX.Element
}

/** 確認ダイアログ（antd の <Modal> のうち、タイトル + OK/キャンセルだけを使う用途） */
export function Modal(props: ModalProps) {
  return (
    <Show when={props.open}>
      <Portal>
        <div class="ui-modal-mask" onClick={() => !props.confirmLoading && props.maskClosable !== false && props.onCancel()}>
          <div class="ui-modal" role="dialog" aria-modal="true" style={props.width ? { width: props.width } : undefined} onClick={e => e.stopPropagation()}>
            <div class="ui-modal-title">{props.title}</div>
            <Show when={props.children}>
              <div class="ui-modal-body">{props.children}</div>
            </Show>
            <div class="ui-modal-footer">
              <Show when={!props.hideCancel}>
                <button class="ui-btn" onClick={props.onCancel} disabled={props.confirmLoading}>
                  {props.cancelText ?? 'Cancel'}
                </button>
              </Show>
              <button class="ui-btn ui-btn-primary" onClick={props.onOk} disabled={props.confirmLoading || props.okDisabled}>
                {props.confirmLoading ? '…' : (props.okText ?? 'OK')}
              </button>
            </div>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
