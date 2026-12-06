// 公開エントリ。import { SqlEditor } from 'sql-editor' の形で使う。
export { SqlEditor } from './editor/SqlEditor';
export { DEFAULT_OPTIONS } from './editor/options';
export type { SqlEditorOptions, CursorInfo } from './editor/options';
export { fetchProvider } from './core/schema';
export type { Provider } from './core/schema';
export type { Pos, Table, Column } from './core/types';
export type { ThemeMode } from './view/theme';
