// 配色とフォント、補完アイコン。
import type { ItemKind } from '../core/types';

export const PAL = {
  light: {
    background: '#ffffff',
    plain: '#1f2328',
    gutter: '#f6f8fa',
    gutterText: '#8c959f',
    currentLine: '#f3f7fc',
    selection: '#b6d6fb',
    // トークンの色
    keyword: '#cf222e',
    function: '#8250df',
    string: '#0a3069',
    number: '#0550ae',
    comment: '#6e7781',
    table: '#953800',
    column: '#116329',
    caret: '#000000',
    // 空白の可視化・検索
    whitespace: '#aab1b9',
    fullWidthSpaceFill: 'rgba(207,34,46,.12)',
    fullWidthSpaceBorder: 'rgba(207,34,46,.6)',
    findHighlight: 'rgba(255,200,0,.45)',
  },
  dark: {
    background: '#0d1117',
    plain: '#e6edf3',
    gutter: '#161b22',
    gutterText: '#6e7681',
    currentLine: '#161b22',
    selection: '#264f78',
    // トークンの色
    keyword: '#ff7b72',
    function: '#d2a8ff',
    string: '#a5d6ff',
    number: '#79c0ff',
    comment: '#8b949e',
    table: '#ffa657',
    column: '#7ee787',
    caret: '#e6edf3',
    // 空白の可視化・検索
    whitespace: '#5b6572',
    fullWidthSpaceFill: 'rgba(255,123,114,.18)',
    fullWidthSpaceBorder: 'rgba(255,123,114,.7)',
    findHighlight: 'rgba(255,200,0,.3)',
  },
};

export const FAMILY = 'ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans Mono CJK JP","MS Gothic",monospace';
export const FONT = '14px ' + FAMILY;

export type Palette = typeof PAL.light;
export type ThemeName = 'light' | 'dark';
export type ThemeMode = 'auto' | ThemeName;

/** 補完ポップアップの種類アイコン */
export const ICON: Record<ItemKind, string> = {
  table: 'T',
  column: 'C',
  keyword: 'K',
  function: 'ƒ',
  snippet: 'S',
};

/**
 * 'auto' のときは、まず <html data-theme> を見て、なければ OS の設定(prefers-color-scheme)に従う。
 * 埋め込み先の画面がテーマを切り替える場合にも追従できる。
 */
export function resolveTheme(mode: ThemeMode): ThemeName {
  if (mode !== 'auto') return mode;

  const pageTheme = document.documentElement.dataset.theme;
  if (pageTheme === 'dark' || pageTheme === 'light') return pageTheme;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
