import { Show, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'

export interface ModalProps {
  open: boolean
  title: JSX.Element
  confirmLoading?: boolean
  okText?: string
  cancelText?: string
  onOk: () => void
  onCancel: () => void
  children?: JSX.Element
}

/** 確認ダイアログ（antd の <Modal> のうち、タイトル + OK/キャンセルだけを使う用途） */
export function Modal(props: ModalProps) {
  return (
    <Show when={props.open}>
      <Portal>
        <div class="ui-modal-mask" onClick={() => !props.confirmLoading && props.onCancel()}>
          <div class="ui-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            <div class="ui-modal-title">{props.title}</div>
            <Show when={props.children}>
              <div class="ui-modal-body">{props.children}</div>
            </Show>
            <div class="ui-modal-footer">
              <button class="ui-btn" onClick={props.onCancel} disabled={props.confirmLoading}>
                {props.cancelText ?? 'Cancel'}
              </button>
              <button class="ui-btn ui-btn-primary" onClick={props.onOk} disabled={props.confirmLoading}>
                {props.confirmLoading ? '…' : (props.okText ?? 'OK')}
              </button>
            </div>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
