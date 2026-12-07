import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { liveQuery } from 'dexie'
import { Icon } from '../../../components/ui/Icon'
import { Modal } from '../../../components/ui/Modal'
import { SqlCode } from '../../../components/SqlCode'
import { message } from '../../../components/ui/toast'
import { sqlitegns_memo_db, type MemoRecord } from '../../../store/db'
import { deleteMemo, formatMemoTime, updateMemoNote } from '../../../lib/memo'
import './index.css'

/** メモ 1 件ぶん。メモ書き(note)はクリックして、その場で編集する */
function MemoCard(props: { memo: MemoRecord; onOpenQuery: (sql: string) => void; onDelete: (memo: MemoRecord) => void }) {
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  // Enter / Esc のあとに input が消えて blur が飛んできても、二重に確定しないための印
  let finished = false

  const startEdit = () => {
    finished = false
    setDraft(props.memo.note)
    setEditing(true)
  }

  const finishEdit = (save: boolean) => {
    if (finished) return
    finished = true
    setEditing(false)
    if (save && props.memo.id !== undefined && draft() !== props.memo.note) {
      void updateMemoNote(props.memo.id, draft())
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.memo.sql)
      message.success('Copied')
    } catch (error) {
      message.error(`Copy failed. ${error}`)
    }
  }

  return (
    <div class="memo-card">
      <div class="memo-meta">
        <span class="memo-time">{formatMemoTime(props.memo.createdAt)}</span>
        <Show when={props.memo.dbName}>
          <span class="memo-db">
            <Icon name="database" size={12} /> {props.memo.dbName}
          </span>
        </Show>
        <span class="memo-actions">
          <button class="ui-btn ui-btn-ghost" title="新しい Query タブで開く" onClick={() => props.onOpenQuery(props.memo.sql)}>
            <Icon name="console" /> Query
          </button>
          <button class="ui-btn" title="SQL をクリップボードへコピー" onClick={() => void copy()}>
            <Icon name="copy" /> Copy
          </button>
          <button class="ui-btn ui-btn-danger" title="このメモを削除" onClick={() => props.onDelete(props.memo)}>
            <Icon name="trash" /> Delete
          </button>
        </span>
      </div>

      <Show
        when={editing()}
        fallback={
          <div class="memo-note" classList={{ 'memo-note-empty': props.memo.note.length === 0 }} title="クリックしてメモ書きを編集" onClick={startEdit}>
            {props.memo.note.length > 0 ? props.memo.note : 'メモ書きを追加…'}
          </div>
        }
      >
        <input
          class="ui-input memo-note-input"
          value={draft()}
          placeholder="メモ書き (Enter で確定 / Esc で取り消し)"
          ref={el =>
            queueMicrotask(() => {
              el.focus()
              el.select()
            })
          }
          onInput={e => setDraft(e.currentTarget.value)}
          onBlur={() => finishEdit(true)}
          onKeyDown={e => {
            // 日本語入力の変換確定の Enter では、メモ書きを確定しない
            if (e.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') finishEdit(true)
            else if (e.key === 'Escape') finishEdit(false)
          }}
        />
      </Show>

      <SqlCode sql={props.memo.sql} />
    </div>
  )
}

/** 保存したクエリの一覧（新しい順）。IndexedDB の変更を購読するので、Query タブで保存するとすぐ反映される */
export default function MemoView(props: { onOpenQuery: (sql: string) => void }) {
  const [memos, setMemos] = createSignal<MemoRecord[]>([])
  const [keyword, setKeyword] = createSignal('')
  const [deleteTarget, setDeleteTarget] = createSignal<MemoRecord | undefined>()

  onMount(() => {
    const subscription = liveQuery(() => sqlitegns_memo_db.memos.orderBy('createdAt').reverse().toArray()).subscribe({
      next: list => setMemos(list),
      error: err => console.error(err),
    })
    onCleanup(() => subscription.unsubscribe())
  })

  // SQL・メモ書き・DB 名のどれかにキーワード(大文字小文字は区別しない)が含まれるものだけ
  const filtered = createMemo(() => {
    const word = keyword().trim().toLowerCase()
    if (word.length === 0) return memos()
    return memos().filter(memo => memo.sql.toLowerCase().includes(word) || memo.note.toLowerCase().includes(word) || (memo.dbName ?? '').toLowerCase().includes(word))
  })

  const confirmDelete = async () => {
    const target = deleteTarget()
    setDeleteTarget(undefined)
    if (target?.id !== undefined) await deleteMemo(target.id)
  }

  return (
    <div class="memo-root">
      <div class="memo-toolbar">
        <input class="ui-input memo-search" placeholder="Search (SQL / メモ書き / DB 名)" value={keyword()} onInput={e => setKeyword(e.currentTarget.value)} />
        <span class="memo-count">{keyword().trim() ? `${filtered().length} / ${memos().length}` : memos().length} memos</span>
      </div>

      <div class="memo-list">
        <Show
          when={filtered().length > 0}
          fallback={<div class="memo-empty">{memos().length === 0 ? 'メモはまだありません。Query タブの「Memo」ボタンで、SQL をここに保存できます。' : '一致するメモがありません。'}</div>}
        >
          <For each={filtered()}>{memo => <MemoCard memo={memo} onOpenQuery={props.onOpenQuery} onDelete={setDeleteTarget} />}</For>
        </Show>
      </div>

      <Modal title="Delete this memo?" okText="Delete" open={deleteTarget() !== undefined} onOk={() => void confirmDelete()} onCancel={() => setDeleteTarget(undefined)}>
        <Show when={deleteTarget()}>{memo => <div class="memo-delete-preview">{memo().note || memo().sql}</div>}</Show>
      </Modal>
    </div>
  )
}
