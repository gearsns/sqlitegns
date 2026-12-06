// 補完候補の生成。カーソル位置の文脈(FROM の後・ドットの後・サブクエリの範囲など)から候補を決める。
// DOM に依存しない。スキーマは SchemaCache から(必要なら非同期に)取得する。
import { FUNCTION_ITEMS, KEYWORD_ITEMS, KEYWORD_SET, KIND_ORDER, SNIPPET_ITEMS } from './constants';
import { BLOCK_COMMENT, LINE_COMMENT, QUOTED_NAME, SINGLE_QUOTED } from './patterns';
import type { SchemaCache } from './schema';
import { inLiteral, semicolonsIn, type LineStates } from './tokenizer';
import type { Column, CompletionItem, Pos, Table, TableRef } from './types';
import { wordBefore } from './words';

export interface CompletionRequest {
  lines: string[];
  states: LineStates;
  cursor: Pos;
  schema: SchemaCache;
  /**
   * 文に書かれていなくても見えているテーブルの名前。
   * Edit 画面は「select * from <テーブル> <入力した SQL>」で実行するので、入力した SQL には FROM がない。
   */
  implicitTable?: string;
}

export interface Suggestions {
  items: CompletionItem[];
  /** 確定時に置き換える範囲の開始位置(カーソルまで) */
  from: Pos;
  /** 入力済みの語(小文字)。Enter で確定するかの判定に使う */
  query: string;
}

/** 文の範囲を調べるとき、カーソルから上下に何行まで見るか */
const MAX_STATEMENT_SCAN_LINES = 300;

/** 一度に候補を絞り込む対象の SQL 句(最後に現れたものが「今いる句」) */
const CLAUSE_KEYWORDS = /\b(select|from|where|on|group|order|having|set|update|into|join|limit|values|insert|delete|union)\b/gi;

/** この語の直後にはテーブル名が来る */
const TABLE_CONTEXT_WORDS = ['from', 'join', 'into', 'update', 'table'];

// ---------------------------------------------------------------------------
// カーソルの文脈を調べる
// ---------------------------------------------------------------------------

/** カーソルがコメント・文字列('...' と $$...$$)の中か。自動表示の抑止に使う */
export function isInLiteral(request: CompletionRequest): boolean {
  const { cursor } = request;
  const textBeforeCursor = request.lines[cursor.line].slice(0, cursor.column);
  return inLiteral(textBeforeCursor, request.states.at(cursor.line));
}

/**
 * カーソルがある文(; 区切り)の、カーソルまでのテキスト(before)と全文(full)。
 * 前後 MAX_STATEMENT_SCAN_LINES 行まで見る。
 */
export function statementAround(request: CompletionRequest): { before: string; full: string } {
  const { lines, cursor } = request;
  const semicolonsAt = (lineIndex: number) => semicolonsIn(lines[lineIndex], request.states.at(lineIndex));
  const semicolonsOnCursorLine = semicolonsAt(cursor.line);

  // --- カーソルより前 ---
  let beforeCursor = lines[cursor.line].slice(0, cursor.column);
  const linesAbove: string[] = [];
  const semicolonsBefore = semicolonsOnCursorLine.filter(column => column < cursor.column);

  if (semicolonsBefore.length) {
    // 同じ行にすでに ; がある: その直後から
    beforeCursor = beforeCursor.slice(semicolonsBefore[semicolonsBefore.length - 1] + 1);
  } else {
    // 上の行へさかのぼって、直前の ; の次から文が始まる
    const lowestLine = Math.max(0, cursor.line - MAX_STATEMENT_SCAN_LINES);
    for (let lineIndex = cursor.line - 1; lineIndex >= lowestLine; lineIndex--) {
      const semicolons = semicolonsAt(lineIndex);
      if (semicolons.length) {
        linesAbove.unshift(lines[lineIndex].slice(semicolons[semicolons.length - 1] + 1));
        break;
      }
      linesAbove.unshift(lines[lineIndex]);
    }
  }

  // --- カーソルより後 ---
  let afterCursor = lines[cursor.line].slice(cursor.column);
  const linesBelow: string[] = [];
  const semicolonsAfter = semicolonsOnCursorLine.filter(column => column >= cursor.column);

  if (semicolonsAfter.length) {
    // 同じ行に ; がある: その手前まで
    afterCursor = afterCursor.slice(0, semicolonsAfter[0] - cursor.column);
  } else {
    // 下の行へ進んで、次の ; の手前で文が終わる
    const highestLine = Math.min(lines.length - 1, cursor.line + MAX_STATEMENT_SCAN_LINES);
    for (let lineIndex = cursor.line + 1; lineIndex <= highestLine; lineIndex++) {
      const semicolons = semicolonsAt(lineIndex);
      if (semicolons.length) {
        linesBelow.push(lines[lineIndex].slice(0, semicolons[0]));
        break;
      }
      linesBelow.push(lines[lineIndex]);
    }
  }

  const before = [...linesAbove, beforeCursor].join('\n');
  const after = afterCursor + (linesBelow.length ? '\n' + linesBelow.join('\n') : '');
  return { before, full: before + after };
}

// ---------------------------------------------------------------------------
// FROM / JOIN で見えているテーブル(スコープ)
// ---------------------------------------------------------------------------

/** 文字列・コメント・引用符つき名前・括弧にマッチする(括弧だけを拾うために、他は読み飛ばす) */
const BRACKET_PATTERN = new RegExp(
  [LINE_COMMENT, BLOCK_COMMENT, SINGLE_QUOTED, QUOTED_NAME, '[()]'].join('|'),
  'g',
);

/**
 * 「位置 offset を囲む括弧(サブクエリ)」を返す関数を作る。
 * 返すのは、開いたままの「(」の通し番号の並び(外側 → 内側)。文字列・コメント内の括弧は数えない。
 * 2つの位置でこの並びが同じなら、同じサブクエリの中にいる。
 */
function scopeOf(sql: string): (offset: number) => number[] {
  const brackets: { offset: number; isOpening: boolean }[] = [];
  let match: RegExpExecArray | null;
  while ((match = BRACKET_PATTERN.exec(sql))) {
    if (match[0] === '(') brackets.push({ offset: match.index, isOpening: true });
    else if (match[0] === ')') brackets.push({ offset: match.index, isOpening: false });
  }

  return offset => {
    const openBrackets: number[] = [];
    brackets.forEach((bracket, bracketNumber) => {
      if (bracket.offset >= offset) return;
      if (bracket.isOpening) openBrackets.push(bracketNumber);
      else openBrackets.pop();
    });
    return openBrackets;
  };
}

/** コメントと '...' の文字列を、同じ長さの空白に置き換える(位置はそのまま。中の FROM や括弧を数えないため) */
const NON_CODE_PATTERN = new RegExp([SINGLE_QUOTED, LINE_COMMENT, BLOCK_COMMENT].join('|'), 'g');
const maskNonCode = (sql: string) => sql.replace(NON_CODE_PATTERN, matched => ' '.repeat(matched.length));

/** FROM / JOIN / UPDATE / INTO のあとに続く「テーブル名 [AS] [エイリアス]」 */
const TABLE_REFERENCE = /\b(?:from|join|update|into)\s+([\w."`]+)(?:\s+(?:as\s+)?([A-Za-z_]\w*))?/gi;

/**
 * FROM / JOIN / UPDATE / INTO の後ろにあるテーブルとエイリアスのうち、位置 offset から見えるものだけを返す。
 * 別のサブクエリの中は見えない。同じエイリアスが入れ子にあるときは内側が優先される。
 */
export function visibleRefs(source: string, offset: number, schema: SchemaCache): TableRef[] {
  const sql = maskNonCode(source);
  const scopeAt = scopeOf(sql);
  const currentScope = scopeAt(offset);
  const refs: Array<TableRef & { depth: number }> = [];

  const pattern = new RegExp(TABLE_REFERENCE);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql))) {
    const [matchedText, tableName, aliasCandidate] = match;
    const table = schema.find(tableName);
    if (!table) continue;

    // 「FROM products JOIN ...」の JOIN をエイリアスと誤認して飲み込むと、次のテーブルを見落とす。
    // キーワードだったらエイリアスではないので、その手前から読み直す
    const aliasIsKeyword = !!aliasCandidate && KEYWORD_SET.has(aliasCandidate.toLowerCase());
    if (aliasIsKeyword) pattern.lastIndex = match.index + matchedText.length - aliasCandidate.length;

    const referenceScope = scopeAt(match.index);
    if (!isVisibleFrom(referenceScope, currentScope)) continue;

    const alias = aliasCandidate && !aliasIsKeyword ? aliasCandidate : table.name;
    refs.push({ alias, table, depth: referenceScope.length });
  }

  // 内側のサブクエリのものを先にして、同じエイリアスは最初の1つだけ残す
  refs.sort((a, b) => b.depth - a.depth);
  const seenAliases = new Set<string>();
  return refs.filter(ref => {
    const aliasKey = ref.alias.toLowerCase();
    if (seenAliases.has(aliasKey)) return false;
    seenAliases.add(aliasKey);
    return true;
  });
}

/** referenceScope にある参照は、currentScope の位置から見えるか(同じか、外側のスコープにあるなら見える) */
function isVisibleFrom(referenceScope: number[], currentScope: number[]): boolean {
  if (referenceScope.length > currentScope.length) return false;
  return referenceScope.every((scopeId, index) => currentScope[index] === scopeId);
}

/**
 * 文に書かれていない暗黙のテーブルを、見えているテーブルの最後に加える。
 * 文の中で同じ名前(エイリアス)がすでに使われているなら、そちらを優先して加えない。
 */
function withImplicitRef(refs: TableRef[], request: CompletionRequest): TableRef[] {
  const name = request.implicitTable?.trim();
  if (!name) return refs;

  const table = request.schema.find(name);
  if (!table) return refs; // まだ存在しない名前(入力途中など)
  const alreadyUsed = refs.some(ref => ref.alias.toLowerCase() === table.name.toLowerCase());
  return alreadyUsed ? refs : [...refs, { alias: table.name, table }];
}

// ---------------------------------------------------------------------------
// 候補の絞り込みと並べ替え
// ---------------------------------------------------------------------------

/** priority が無い候補の優先度(CompletionItem.priority と同じ値) */
const DEFAULT_PRIORITY = 100;

/** query の文字が text にこの順で(飛び飛びでも)含まれるか */
function isSubsequence(text: string, query: string): boolean {
  let matchedCount = 0;
  for (const char of text) {
    if (char === query[matchedCount]) matchedCount++;
  }
  return matchedCount === query.length;
}

/** 入力済みの語 query で候補を絞り込み、並べ替える(前方一致 → 部分一致 → あいまい一致、同順位は種類順 → 優先度 → 名前順) */
function rankItems(items: CompletionItem[], query: string): CompletionItem[] {
  const ranked: CompletionItem[] = [];
  for (const item of items) {
    const key = (item.filterKey || item.label).toLowerCase();
    const tier = matchTier(key, query);
    if (tier < 0) continue;
    ranked.push({ ...item, score: tier * 10 + KIND_ORDER[item.kind] });
  }
  return ranked.sort((first, second) =>
    first.score! - second.score!
    || (first.priority ?? DEFAULT_PRIORITY) - (second.priority ?? DEFAULT_PRIORITY)
    || first.label.localeCompare(second.label));
}

/** 一致の強さ: 0 = 前方一致(または入力なし)、1 = 部分一致、2 = あいまい一致、-1 = 一致しない */
function matchTier(key: string, query: string): number {
  if (!query || key.startsWith(query)) return 0;
  if (key.includes(query)) return 1;
  if (isSubsequence(key, query)) return 2;
  return -1;
}

// ---------------------------------------------------------------------------
// 候補の組み立て
// ---------------------------------------------------------------------------

function columnItem(label: string, column: Column, tableName: string, filterKey?: string): CompletionItem {
  return { label, insert: label, filterKey, kind: 'column', detail: column.type + ' · ' + tableName };
}

function tableItem(table: Table): CompletionItem {
  const detail = table.detail || (table.columns ? table.columns.length + ' columns' : 'table');
  return { label: table.name, insert: table.name, kind: 'table', detail };
}

/** FROM / JOIN に出てきたテーブル名・エイリアス自体(確定すると「名前.」まで入り、続けてカラム候補が出る) */
function aliasItem(ref: TableRef): CompletionItem {
  const detail = ref.alias === ref.table.name ? 'table' : 'alias · ' + ref.table.name;
  return { label: ref.alias, insert: ref.alias + '.', kind: 'table', detail };
}

/** 「alias.」「table.」の後ろ: そのテーブルのカラム(と *) */
async function columnsOfTable(table: Table, schema: SchemaCache): Promise<CompletionItem[]> {
  await schema.loadColumns(table);
  const items = (table.columns ?? []).map(column => columnItem(column.name, column, table.name));
  items.push({ label: '*', insert: '*', kind: 'column', detail: 'all columns' });
  return items;
}

/** 式の中(SELECT / WHERE など)で出す、カラム・エイリアスの候補 */
async function columnCandidates(refs: TableRef[], tables: Table[], schema: SchemaCache): Promise<CompletionItem[]> {
  await Promise.all(refs.map(ref => schema.loadColumns(ref.table).catch(() => {})));
  const items: CompletionItem[] = refs.map(aliasItem);

  if (refs.length) {
    // 複数テーブルのときは「エイリアス.カラム」の形で出す(絞り込みはカラム名だけで効く)
    for (const ref of refs) {
      for (const column of ref.table.columns ?? []) {
        const label = refs.length > 1 ? ref.alias + '.' + column.name : column.name;
        items.push(columnItem(label, column, ref.table.name, column.name));
      }
    }
  } else {
    // FROM がまだないときは、取得済みの全テーブルのカラムを(重複なしで)出す
    const seenNames = new Set<string>();
    for (const table of tables) {
      for (const column of table.columns ?? []) {
        if (seenNames.has(column.name)) continue;
        seenNames.add(column.name);
        items.push(columnItem(column.name, column, table.name));
      }
    }
  }
  return items;
}

/** textBefore(カーソルより前の文)から、今いる句を返す('' = どの句にもいない)。JOIN は FROM と同じ扱い */
function currentClause(textBefore: string): string {
  const codeOnly = textBefore.replace(new RegExp(`'(?:[^']|'')*'|${LINE_COMMENT}`, 'g'), '');
  const lastClause = [...codeOnly.matchAll(CLAUSE_KEYWORDS)].pop();
  const clause = lastClause ? lastClause[1].toLowerCase() : '';
  return clause === 'join' ? 'from' : clause;
}

/**
 * 補完候補を作る。force = false(自動表示)で、候補を出す文脈でなければ null。
 * force = true(Ctrl+Space)なら文脈を問わず出す。
 */
export async function suggest(request: CompletionRequest, force: boolean): Promise<Suggestions | null> {
  const { cursor, schema } = request;
  const word = wordBefore(request.lines[cursor.line], cursor.column);
  await schema.loadTables();
  const tables = schema.tables ?? [];

  const statement = statementAround(request);
  const textBefore = statement.before.slice(0, statement.before.length - word.length); // 入力中の語は除く
  const refs = withImplicitRef(visibleRefs(statement.full, statement.before.length, schema), request);

  // 確定時に置き換える範囲。通常は入力中の語だけ
  let from: Pos = { line: cursor.line, column: cursor.column - word.length };

  const afterDot = /([\w"`]+)\.$/.exec(textBefore);
  // 修飾子なしの単独の「.」(例: select .id)は、確定時にドットごと置き換える
  const strayDot = !afterDot && /(^|[^\w"`)])\.$/.test(textBefore);
  if (strayDot) from = { line: cursor.line, column: cursor.column - word.length - 1 };

  let candidates: CompletionItem[];

  if (afterDot) {
    const qualifier = afterDot[1].replace(/["`]/g, '').toLowerCase();
    const table = refs.find(ref => ref.alias.toLowerCase() === qualifier)?.table ?? schema.find(qualifier);
    if (!table) return null;
    candidates = await columnsOfTable(table, schema);
  } else {
    const previousWord = (/(\w+)\s*$/.exec(textBefore) || [])[1]?.toLowerCase();
    const clause = currentClause(textBefore);
    const afterTableKeyword = !!previousWord && TABLE_CONTEXT_WORDS.includes(previousWord);
    const afterCommaInFrom = clause === 'from' && /,\s*$/.test(textBefore);
    const isTableContext = afterTableKeyword || afterCommaInFrom;

    // 自動表示は、入力中の語があるか、テーブル名が来る場所のときだけ
    if (!word && !force && !isTableContext && !strayDot) return null;

    if (isTableContext) {
      candidates = tables.map(tableItem);
    } else {
      const wantsColumns = clause !== 'from' && clause !== 'into' && textBefore.trim() !== '';
      candidates = wantsColumns ? await columnCandidates(refs, tables, schema) : [];
      // WITH / SELECT / INSERT / UPDATE は文頭でしか使えない。途中では出さない。
      // implicitTable があるとき(Edit 画面)は、入力欄の先頭でも「select * from <テーブル>」の続きなので出さない
      const atStatementStart = textBefore.trim() === '' && !request.implicitTable?.trim();
      const snippets = SNIPPET_ITEMS.filter(item => !item.startOnly || atStatementStart);
      candidates.push(...snippets, ...FUNCTION_ITEMS, ...KEYWORD_ITEMS);
    }
  }

  const query = word.toLowerCase();
  return { items: rankItems(candidates, query), from, query };
}
