import { createContext, createSignal, useContext, type Accessor, type JSX } from 'solid-js'
import Database from '../lib/database'

/**
 * アプリ全体で共有する状態。
 * React 版は useReducer（Set / RefreshDatabase）だったが、Database は 1 インスタンスを使い回し、
 * 「作り直した・開いた・テーブル構成が変わった」ときに version を進めて購読側に知らせる形にした。
 */
export interface AppStore {
  readonly database: Database
  /** database の内容（テーブル構成）が変わるたびに増える。購読すると再計算される */
  readonly version: Accessor<number>
  readonly fileHandle: Accessor<FileSystemFileHandle | null>
  setFileHandle: (handle: FileSystemFileHandle | null) => void
  /** database が作り直された・開かれた・スキーマが変わったことを通知する */
  notify: () => void
}

export function createAppStore(): AppStore {
  const database = new Database()
  const [version, setVersion] = createSignal(0)
  const [fileHandle, setFileHandle] = createSignal<FileSystemFileHandle | null>(null)
  return {
    database,
    version,
    fileHandle,
    setFileHandle: handle => setFileHandle(handle),
    notify: () => setVersion(v => v + 1),
  }
}

const StoreContext = createContext<AppStore>()

export function StoreProvider(props: { children: JSX.Element }) {
  const store = createAppStore()
  return <StoreContext.Provider value={store}>{props.children}</StoreContext.Provider>
}

export function useStore(): AppStore {
  const store = useContext(StoreContext)
  if (!store) throw new Error('useStore must be used inside <StoreProvider>')
  return store
}
