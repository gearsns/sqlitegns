// SQL の予約語・関数・スニペットなど、補完とトークナイザが使う定数。
import type { CompletionItem } from './types';

const words = (text: string) => text.split(' ');

export const KEYWORDS = [
  ...words('select from where and or not in is null like between exists'),
  ...words('join inner left right full outer cross natural on as'),
  ...words('group by order having limit offset union all distinct'),
  ...words('insert into values update set delete'),
  ...words('create table alter drop index view'),
  ...words('with case when then else end asc desc using returning'),
];

export const FUNCTIONS = [
  ...words('count sum avg min max coalesce nullif cast'),
  ...words('length lower upper trim substring replace concat'),
  ...words('now date_trunc extract round abs row_number rank over'),
];

export const KEYWORD_SET = new Set(KEYWORDS);
export const FUNCTION_SET = new Set(FUNCTIONS);

/** よく使うキーワード(この順に優先)。ここに無いものは後ろ。同じ一致度のとき WHERE が WHEN より上に来る */
const COMMON_KEYWORDS = words(
  'where and or order group by limit join left on as in not null like between is desc asc having',
);
const COMMON_FUNCTIONS = words(
  'count',
);
const keywordPriority = (keyword: string) => {
  const index = COMMON_KEYWORDS.indexOf(keyword);
  return index < 0 ? 100 : index;
};
const functionPriority = (name: string) => {
  const index = COMMON_FUNCTIONS.indexOf(name);
  return index < 0 ? 100 : index;
};

export const KEYWORD_ITEMS: CompletionItem[] = KEYWORDS.map(keyword => ({
  label: keyword.toUpperCase(),
  insert: keyword.toUpperCase() + ' ',
  kind: 'keyword',
  detail: 'keyword',
  priority: keywordPriority(keyword),
}));

export const FUNCTION_ITEMS: CompletionItem[] = FUNCTIONS.map(name => ({
  label: name.toUpperCase() + '()',
  insert: name.toUpperCase() + '($0)', // $0 = 確定後にカーソルを置く位置
  kind: 'function',
  detail: 'function',
  priority: functionPriority(name),
}));

/** スニペット。filterKey は絞り込みに使う文字列。startOnly = 文頭でしか使えない(途中では候補に出さない) */
const snippet = (label: string, insert: string, filterKey: string, startOnly = false): CompletionItem =>
  ({ label, insert, filterKey, kind: 'snippet', detail: 'snippet', startOnly });

export const SNIPPET_ITEMS: CompletionItem[] = [
  snippet('SELECT … FROM', 'SELECT *\nFROM $0', 'select', true),
  snippet('JOIN … ON', 'JOIN $0 ON ', 'join'),
  snippet('INSERT INTO … VALUES', 'INSERT INTO $0 ()\nVALUES ()', 'insert', true),
  snippet('UPDATE … SET', 'UPDATE $0\nSET \nWHERE ', 'update', true),
  snippet('CASE WHEN … END', 'CASE WHEN $0 THEN  ELSE  END', 'case'),
  snippet('WITH … AS (…)', 'WITH $0 AS (\n  \n)', 'with', true),
];

/** 候補の並び順(小さいほど上)。同じ一致度なら、この順に並ぶ */
export const KIND_ORDER: Record<CompletionItem['kind'], number> = {
  column: 0,
  table: 1,
  snippet: 2,
  function: 3,
  keyword: 4,
};
