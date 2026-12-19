import { createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { liveQuery } from 'dexie'
import { Menu, type MenuItem } from '../../../components/ui/Menu'
import { ContextMenu, type ContextMenuItem } from '../../../components/ui/ContextMenu'
import { Modal } from '../../../components/ui/Modal'
import { Icon } from '../../../components/ui/Icon'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import { canSavePicker } from '../../../lib/database'
import { quoteIdentifier } from '../../../lib/sqlText'
import { sqlitegns_db, sqlitegns_state_db } from '../../../store/db'
import ImportDialog from './ImportDialog'
import DiffDialog from './DiffDialog'
import DdlDialog, { type DdlTarget } from './DdlDialog'
import { dropSql, loadObjectSql } from '../../../lib/ddl'
import { formatBytes, type DbSizeInfo } from '../../../lib/vacuum'

interface RecentEntry {
  fileUri: string
  name: string
}

const getItem = (label: JSX.Element, key: string, icon?: JSX.Element, children?: MenuItem[], extra?: Partial<MenuItem>): MenuItem => ({ key, label, icon, children, ...extra })

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError'

/** CSV / TSV として取り込むファイルか（拡張子で判断する） */
const isDelimitedText = (file: File) => /\.(csv|tsv|txt)$/i.test(file.name)

/** ファイル選択ダイアログで、取り込む CSV / TSV を選ぶ。キャンセルしたら null */
const pickDelimitedFile = () =>
  new Promise<File | null>(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain'
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })

export interface SchemaProps {
  addEdit: (tableName?: string) => void
  addQuery: (sql?: string, title?: string) => void
  /** テーブル名・カラム名を、いま開いている SQL エディタに貼り付ける（ダブルクリック） */
  insertText: (text: string) => void
  /** Memo タブ（保存したクエリの一覧）を開く */
  openMemo: () => void
}

/** テーブルを右クリックしたときのメニュー項目 */
const TABLE_MENU_ITEMS: ContextMenuItem[] = [
  { key: 'both', label: 'Open in Query + Edit', icon: <Icon name="table" /> },
  { key: 'query', label: 'Open in Query', icon: <Icon name="console" /> },
  { key: 'edit', label: 'Open in Edit', icon: <Icon name="edit" /> },
  { key: 'ddl', label: 'Edit DDL', icon: <Icon name="note" /> },
  { key: 'drop', label: 'Drop…', icon: <Icon name="trash" /> },
]

export default function Schema(props: SchemaProps) {
  const store = useStore()
  const database = store.database
  const [openSave, setSaveOpen] = createSignal(false)
  const [confirmLoading, setConfirmLoading] = createSignal(false)
  const [recent, setRecent] = createSignal<RecentEntry[]>([])
  const [dragOver, setDragOver] = createSignal(false)
  const [importFile, setImportFile] = createSignal<File | null>(null)
  const [diffOpen, setDiffOpen] = createSignal(false)
  const [ddlTarget, setDdlTarget] = createSignal<DdlTarget | null>(null)
  const [dropTarget, setDropTarget] = createSignal<{ type: 'table' | 'view'; name: string } | null>(null)
  const [vacuumInfo, setVacuumInfo] = createSignal<DbSizeInfo | null>(null)
  const [tableMenu, setTableMenu] = createSignal<{ x: number; y: number; table: string } | null>(null)
  /** 未保存の変更があるまま New / Open しようとしたとき、確認のあとに実行する処理 */
  const [discardPending, setDiscardPending] = createSignal<(() => void | Promise<void>) | null>(null)

  const createDB = async () => {
    await database.create()
    store.setFileHandle(null)
    store.notify()
  }
  onMount(() => {
    void createDB()
    // 最近開いたファイル（IndexedDB の変更を購読する。React 版の dexie-react-hooks useLiveQuery 相当）
    const subscription = liveQuery(() => sqlitegns_state_db.items.get('recently.opened')).subscribe({
      next: item => setRecent(item?.value?.entries ?? []),
      error: err => console.error(err),
    })
    onCleanup(() => subscription.unsubscribe())
  })

  /**
   * 今の DB を捨てる操作（New / Open）の前に呼ぶ。未保存の変更があれば確認ダイアログを出し、OK のときだけ action を実行する。
   * 変更が無ければそのまま実行する。
   */
  const guardDiscard = (action: () => void | Promise<void>) => {
    if (database.db && database.isDirty) {
      // 関数をそのまま state に入れるため、更新関数と取り違えないよう () => で包む
      setDiscardPending(() => action)
      return
    }
    void action()
  }

  const confirmDiscard = () => {
    const action = discardPending()
    setDiscardPending(null)
    if (action) void action()
  }

  const openDB = async (source?: string | FileSystemFileHandle | File) => {
    try {
      let target: FileSystemFileHandle | File | undefined
      if (typeof source === 'string') {
        const item = await sqlitegns_db.store.where('name').equals(source).first()
        target = item?.handle
      } else {
        target = source
      }
      await database.open(target)
      const fileHandle = database.fileHandle
      if (fileHandle) {
        await sqlitegns_db.store.put({ name: fileHandle.name, handle: fileHandle })
        let itemtable = await sqlitegns_state_db.items.get('recently.opened')
        const entry: RecentEntry = { fileUri: `file:///${fileHandle.name}`, name: fileHandle.name }
        if (itemtable) {
          if (itemtable.value['entries']) {
            const entries = (itemtable.value['entries'] as RecentEntry[]).filter(elem => elem.name != fileHandle.name)
            entries.push(entry)
            itemtable.value['entries'] = entries.slice(-5)
          }
        } else {
          itemtable = { name: 'recently.opened', value: { entries: [entry] } }
        }
        await sqlitegns_state_db.items.put(itemtable)
      }
      store.setFileHandle(fileHandle)
      store.notify()
      message.success(`${database.file?.name} file opened successfully`)
    } catch (err) {
      if (!isAbort(err)) message.error(`file opened failed. ${err}`)
    }
  }

  const fileItems = createMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [getItem('New', 'new', <Icon name="database" />), getItem('Open', 'open', <Icon name="database" />)]
    if (canSavePicker()) {
      const entries = recent()
      items.push(
        getItem(
          'Recent',
          'recent',
          <Icon name="menu" />,
          entries.length > 0 ? entries.map(entry => getItem(entry.name, entry.fileUri, <Icon name="file" />)) : [getItem('None', 'none')],
        ),
      )
    }
    items.push(getItem('Save', 'save', <Icon name="save" />))
    if (canSavePicker()) {
      items.push(getItem('SaveAs', 'saveas', <Icon name="export" />))
    }
    return [getItem('File', 'file_menu', <Icon name="menu" />, items)]
  })

  // File はファイルそのものの操作だけ。DB の中身を扱う機能は Tools にまとめる（普段は閉じておく）
  const toolsItems: MenuItem[] = [
    getItem('Tools', 'tools_menu', <Icon name="menu" />, [
      getItem('New Table', 'newtable', <Icon name="table" />),
      getItem('New View', 'newview', <Icon name="table" />),
      getItem('Import CSV/TSV', 'import', <Icon name="download" />),
      getItem('Compare DB', 'diff', <Icon name="database" />),
      getItem('Vacuum', 'vacuum', <Icon name="database" />),
    ]),
  ]

  const editItems: MenuItem[] = [
    getItem('Edit', 'edit_menu', <Icon name="menu" />, [
      getItem('Query', 'query', <Icon name="console" />),
      getItem('Edit', 'edit', <Icon name="edit" />),
      getItem('Memo', 'memo', <Icon name="note" />),
    ]),
  ]

  // テーブル → カラムのツリー。DB が変わるたび（version）に作り直す
  const tableItems = createMemo<MenuItem[]>(() => {
    store.version()
    return database.table_info.map(table =>
      getItem(
        table.name,
        table.name,
        <Icon name="table" />,
        table.fields.map(field => {
          // NULL,INTEGER,REAL,TEXT,BLOB
          const icon = <Icon name={field.pk == 1 ? 'key' : 'tag'} />
          const label = field.type && field.type.length > 0 ? `${field.name} [${field.type}]` : field.name
          // ダブルクリック / ドラッグで貼り付けるのはカラム名。Shift を押していると `テーブル名.カラム名`
          return getItem(<span>{label}</span>, `${table.name}.${field.name}`, icon, undefined, {
            text: quoteIdentifier(field.name),
            altText: `${quoteIdentifier(table.name)}.${quoteIdentifier(field.name)}`,
          })
        }),
        { text: quoteIdentifier(table.name) },
      ),
    )
  })

  // テーブル行だけ右クリックメニューを出す（カラム行のキーは `テーブル名.カラム名` なので、テーブル名と一致するものだけ拾う）
  const onTableContextMenu = (key: string, e: MouseEvent) => {
    if (!database.table_info.some(table => table.name === key)) return
    setTableMenu({ x: e.clientX, y: e.clientY, table: key })
  }

  const onTableMenuSelect = (table: string, action: string) => {
    const query = () => props.addQuery(`SELECT * FROM ${quoteIdentifier(table)};`, table)
    const edit = () => props.addEdit(table)
    // 最後に開いたタブが選ばれた状態になる（both のときは Edit）
    if (action === 'both') {
      query()
      edit()
    } else if (action === 'query') {
      query()
    } else if (action === 'edit') {
      edit()
    } else if (action === 'ddl') {
      const info = database.table_info.find(t => t.name === table)
      if (info?.type === 'view') {
        setDdlTarget({ kind: 'view', name: table })
      } else if (/^\s*CREATE\s+VIRTUAL/i.test(loadObjectSql(database, table)?.sql ?? '')) {
        message.error('仮想テーブル（CREATE VIRTUAL TABLE）は、DDL エディタでは編集できません。Query で SQL を書いてください。')
      } else if (table.toLowerCase().startsWith('sqlite_')) {
        message.error('sqlite_ で始まるテーブルは、SQLite の内部用なので編集できません。')
      } else {
        setDdlTarget({ kind: 'table', name: table })
      }
    } else if (action === 'drop') {
      const info = database.table_info.find(t => t.name === table)
      setDropTarget({ type: info?.type === 'view' ? 'view' : 'table', name: table })
    }
  }

  const doDrop = () => {
    const target = dropTarget()
    if (!target) return
    try {
      database.exec(dropSql(target.type, target.name))
      database.refresh()
      store.notify()
      message.success(`${target.name} を削除しました（ファイルに残すには Save してください）`)
    } catch (err) {
      message.error(`削除できませんでした。${err}`)
    }
    setDropTarget(null)
  }

  const newObject = (kind: 'table' | 'view') => {
    if (!database.db) {
      message.error('file open')
      return
    }
    setDdlTarget({ kind, name: null })
  }

  /** 主キーが無く、ROWID で行を特定しているテーブル（VACUUM で ROWID が振り直されることがある） */
  const rowidTables = () => database.table_info.filter(t => t.type === 'table' && t.rowid).map(t => t.name)

  const openVacuum = () => {
    if (!database.db) {
      message.error('file open')
      return
    }
    setVacuumInfo(database.sizeInfo())
  }

  const doVacuum = () => {
    try {
      const { before, after } = database.vacuum()
      message.success(`VACUUM しました（${formatBytes(before.bytes)} → ${formatBytes(after.bytes)}。ファイルに残すには Save してください）`)
    } catch (err) {
      message.error(`VACUUM できませんでした。${err}`)
    }
    setVacuumInfo(null)
  }

  const saveDB = async () => {
    setConfirmLoading(true)
    try {
      await database.save()
    } catch (err) {
      if (!isAbort(err)) message.error(`save failed. ${err}`)
    } finally {
      setConfirmLoading(false)
      setSaveOpen(false)
    }
  }

  const onClick = async (key: string) => {
    switch (key) {
      case 'new':
        guardDiscard(createDB)
        break
      case 'open':
        guardDiscard(() => openDB())
        break
      case 'newtable':
        newObject('table')
        break
      case 'newview':
        newObject('view')
        break
      case 'import': {
        if (!database.db) {
          message.error('file open')
          break
        }
        const file = await pickDelimitedFile()
        if (file) setImportFile(file)
        break
      }
      case 'diff':
        if (!database.db) {
          message.error('file open')
          break
        }
        setDiffOpen(true)
        break
      case 'vacuum':
        openVacuum()
        break
      case 'save':
        setSaveOpen(true)
        break
      case 'saveas':
        if (database.db) {
          try {
            await database.saveAs()
          } catch (err) {
            if (!isAbort(err)) message.error(`save failed. ${err}`)
          }
        }
        break
      case 'edit':
        props.addEdit()
        break
      case 'query':
        props.addQuery()
        break
      case 'memo':
        props.openMemo()
        break
      default: {
        const m = key.match(/^file:\/\/\/(.*)/)
        if (m) guardDiscard(() => openDB(m[1]))
      }
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const items = Array.from(e.dataTransfer?.items ?? []).filter(item => item.kind === 'file')
    // DataTransfer はイベントの後に使えなくなるので、await の前にまとめて取り出す
    const handles = items.map(item => (item.getAsFileSystemHandle ? item.getAsFileSystemHandle() : Promise.resolve(null)))
    const files = items.map(item => item.getAsFile())
    void (async () => {
      for (let i = 0; i < items.length; i++) {
        // .csv / .tsv / .txt は、DB ではなくインポートの対象
        const dropped = files[i]
        if (dropped && isDelimitedText(dropped)) {
          if (database.db) setImportFile(dropped)
          return
        }
        const entry = await handles[i]
        if (entry && entry.kind === 'file') {
          guardDiscard(() => openDB(entry as FileSystemFileHandle))
          return
        }
        // File System Access API 非対応のブラウザ: File から直接開く
        if (!entry && files[i]) {
          guardDiscard(() => openDB(files[i]!))
          return
        }
      }
    })()
  }

  return (
    <div class="schema">
      <div class="schema-menus">
        <Menu onClick={onClick} defaultOpenKeys={['file_menu']} items={fileItems()} />
        <Menu onClick={onClick} defaultOpenKeys={['edit_menu']} items={editItems} />
        <Menu onClick={onClick} items={toolsItems} />
        <Menu items={tableItems()} onContextMenu={onTableContextMenu} onItemDoubleClick={(item, e) => props.insertText(e.shiftKey && item.altText ? item.altText : item.text!)} />
      </div>
      <Show when={tableMenu()} keyed>
        {menu => <ContextMenu x={menu.x} y={menu.y} items={TABLE_MENU_ITEMS} onSelect={action => onTableMenuSelect(menu.table, action)} onClose={() => setTableMenu(null)} />}
      </Show>
      <Show when={importFile()} keyed>
        {file => <ImportDialog file={file} onClose={() => setImportFile(null)} />}
      </Show>
      <Show when={diffOpen()}>
        <DiffDialog onClose={() => setDiffOpen(false)} onOpenQuery={(sql, title) => props.addQuery(sql, title)} />
      </Show>
      <Show when={ddlTarget()} keyed>
        {target => <DdlDialog target={target} onClose={() => setDdlTarget(null)} onOpenQuery={(sql, title) => props.addQuery(sql, title)} />}
      </Show>
      <Modal title={`${dropTarget()?.type === 'view' ? 'View' : 'Table'} 「${dropTarget()?.name ?? ''}」を削除しますか？`} open={dropTarget() !== null} okText="Drop" onOk={doDrop} onCancel={() => setDropTarget(null)}>
        <p>{dropTarget()?.type === 'view' ? 'ビューの定義が削除されます。' : 'テーブルのデータ・インデックス・トリガーがすべて削除されます。'}実行後は元に戻せません。ファイルへは Save したときに反映されます。</p>
      </Modal>
      <Modal title="Vacuum（空き領域を詰める）" open={vacuumInfo() !== null} okText="Vacuum" onOk={doVacuum} onCancel={() => setVacuumInfo(null)} width="480px">
        <Show when={vacuumInfo()} keyed>
          {info => (
            <>
              <p style={{ margin: '0 0 10px' }}>
                いまのサイズ: <b>{formatBytes(info.bytes)}</b>（空きページ {info.freePages} / {info.pageCount}）
                <br />
                {info.freePages > 0 ? <>減らせる見込み: 約 <b>{formatBytes(info.reclaimableBytes)}</b></> : '空きページが無いので、サイズはほとんど変わりません。'}
              </p>
              <p style={{ margin: '0 0 10px' }}>削除などで空いたままの領域を詰めて、DB を作り直します。テーブルの定義やデータの内容は変わりません。</p>
              <p style={{ margin: '0 0 10px' }}>対象はメモリ上の DB です。ファイルへは Save したときに反映されます。</p>
              <Show when={rowidTables().length > 0}>
                <p style={{ margin: '0 0 10px' }}>
                  ⚠ 主キーの無いテーブル（{rowidTables().join(', ')}）は、ROWID が振り直されることがあります。これらを開いている <b>Edit タブは、実行後に閉じて開き直してください</b>（そのまま Commit すると、別の行を更新・削除するおそれがあります）。
                </p>
              </Show>
            </>
          )}
        </Show>
      </Modal>
      <Modal title="未保存の変更を破棄しますか？" open={discardPending() !== null} okText="破棄して続行" cancelText="キャンセル" onOk={confirmDiscard} onCancel={() => setDiscardPending(null)}>
        <p>いま開いている DB には、ファイルに保存していない変更があります。続けると、その変更は失われます。残したいときは、キャンセルして先に Save してください。</p>
      </Modal>
      <Modal title="Save it?" open={openSave()} onOk={saveDB} confirmLoading={confirmLoading()} onCancel={() => setSaveOpen(false)} />
      <div
        class="ui-dropzone"
        classList={{ 'ui-dropzone-over': dragOver() }}
        onClick={() => guardDiscard(() => openDB())}
        onDragOver={e => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <p class="ui-dropzone-icon">
          <Icon name="database" size={40} />
        </p>
        <p class="ui-dropzone-text">Click or drag file to this area to opened</p>
        <p class="ui-dropzone-hint">Support for a single or bulk upload. Strictly prohibited from uploading company data or other banned files.</p>
      </div>
    </div>
  )
}
