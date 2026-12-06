import { createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js'
import { liveQuery } from 'dexie'
import { Menu, type MenuItem } from '../../../components/ui/Menu'
import { Modal } from '../../../components/ui/Modal'
import { Icon } from '../../../components/ui/Icon'
import { message } from '../../../components/ui/toast'
import { useStore } from '../../../store'
import { canSavePicker } from '../../../lib/database'
import { sqlitegns_db, sqlitegns_state_db } from '../../../store/db'

interface RecentEntry {
  fileUri: string
  name: string
}

const getItem = (label: JSX.Element, key: string, icon?: JSX.Element, children?: MenuItem[]): MenuItem => ({ key, label, icon, children })

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError'

export interface SchemaProps {
  addEdit: () => void
  addQuery: () => void
}

export default function Schema(props: SchemaProps) {
  const store = useStore()
  const database = store.database
  const [openSave, setSaveOpen] = createSignal(false)
  const [confirmLoading, setConfirmLoading] = createSignal(false)
  const [recent, setRecent] = createSignal<RecentEntry[]>([])
  const [dragOver, setDragOver] = createSignal(false)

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

  const editItems: MenuItem[] = [
    getItem('Edit', 'edit_menu', <Icon name="menu" />, [
      getItem('Query', 'query', <Icon name="console" />),
      getItem('Edit', 'edit', <Icon name="edit" />),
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
          return getItem(<span>{label}</span>, `${table.name}.${field.name}`, icon)
        }),
      ),
    )
  })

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
        await createDB()
        break
      case 'open':
        void openDB()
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
      default: {
        const m = key.match(/^file:\/\/\/(.*)/)
        if (m) void openDB(m[1])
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
        const entry = await handles[i]
        if (entry && entry.kind === 'file') {
          void openDB(entry as FileSystemFileHandle)
          return
        }
        // File System Access API 非対応のブラウザ: File から直接開く
        if (!entry && files[i]) {
          void openDB(files[i]!)
          return
        }
      }
    })()
  }

  return (
    <div class="app">
      <Menu onClick={onClick} defaultOpenKeys={['file_menu']} items={fileItems()} />
      <Menu onClick={onClick} defaultOpenKeys={['edit_menu']} items={editItems} />
      <Menu items={tableItems()} />
      <Modal title="Save it?" open={openSave()} onOk={saveDB} confirmLoading={confirmLoading()} onCancel={() => setSaveOpen(false)} />
      <div
        class="ui-dropzone"
        classList={{ 'ui-dropzone-over': dragOver() }}
        onClick={() => void openDB()}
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
