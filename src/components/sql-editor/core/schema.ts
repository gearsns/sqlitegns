// スキーマ(テーブル・カラム)の取得とキャッシュ。サーバーから非同期に取れる。
import type { NameLookup } from './tokenizer';
import type { Column, Table } from './types';

/** スキーマの取得元。REST でも何でも、この2つを実装すればよい */
export interface Provider {
  tables(): Promise<{ name: string; detail?: string }[]>;
  columns(table: string): Promise<Column[]>;
}

/**
 * REST 版の Provider。
 *   GET {base}/tables                 -> [{ name, detail? }] または string[]
 *   GET {base}/tables/{name}/columns  -> [{ name, type }](旧形式の [{ n, t }] も受け付ける)
 */
export function fetchProvider(base: string, init?: RequestInit): Provider {
  async function getJson(path: string) {
    const response = await fetch(base + path, init);
    if (!response.ok) throw new Error(response.status + ' ' + path);
    return response.json();
  }

  return {
    async tables() {
      const rows: any[] = await getJson('/tables');
      return rows.map(row => typeof row === 'string' ? { name: row } : { name: row.name, detail: row.detail });
    },
    async columns(tableName) {
      const rows: any[] = await getJson('/tables/' + encodeURIComponent(tableName) + '/columns');
      return rows.map(row => ({ name: row.name ?? row.n, type: row.type ?? row.t ?? '' }));
    },
  };
}

/**
 * Provider の結果をキャッシュする。
 *  - テーブル一覧は最初に1回だけ取得(同時呼び出しは同じ Promise を共有)
 *  - カラムはテーブルごとに必要になった時点で取得
 * 取得が済むたびに onChange が呼ばれる(色分けの更新など)。インスタンスごとに独立。
 */
export class SchemaCache implements NameLookup {
  /** 取得済みのテーブル一覧(未取得は null) */
  tables: Table[] | null = null;

  /** 取得中の Promise。同じものを何度も取りに行かないために持つ */
  private tablesLoading?: Promise<void>;
  private columnLoads = new Map<string, Promise<void>>();

  /** 色分け用の名前の索引(小文字) */
  private tableNames = new Set<string>();
  private columnNames = new Set<string>();

  constructor(
    private provider: Provider | undefined,
    private onChange: () => void = () => {},
  ) {}

  /** 取得元を差し替える(キャッシュは捨てて、テーブル一覧を取り直す) */
  setProvider(provider: Provider | undefined) {
    this.provider = provider;
    this.tables = null;
    this.tablesLoading = undefined;
    this.columnLoads.clear();
    this.reindex();
    this.loadTables().catch(() => {});
  }

  isTable(lower: string) { return this.tableNames.has(lower); }
  isColumn(lower: string) { return this.columnNames.has(lower); }

  /** "public.users" や "users" から取得済みのテーブルを探す */
  find(name: string): Table | undefined {
    const bareName = name.replace(/["`]/g, '').split('.').pop()!.toLowerCase();
    return this.tables?.find(table => table.name.toLowerCase() === bareName);
  }

  loadTables(): Promise<void> {
    if (!this.provider) {
      this.tables ??= [];
      return Promise.resolve();
    }
    this.tablesLoading ??= this.provider.tables()
      .then(tableList => {
        this.tables = tableList.map(row => ({ name: row.name, detail: row.detail }));
        this.reindex();
      })
      .catch(error => {
        this.tablesLoading = undefined; // 失敗したら次回また取りに行く
        throw error;
      });
    return this.tablesLoading;
  }

  loadColumns(table: Table): Promise<void> {
    if (table.columns || !this.provider) return Promise.resolve();

    let loading = this.columnLoads.get(table.name);
    if (!loading) {
      loading = this.provider.columns(table.name)
        .then(columns => {
          table.columns = columns;
          this.reindex();
        })
        .catch(error => {
          this.columnLoads.delete(table.name); // 失敗したら次回また取りに行く
          throw error;
        });
      this.columnLoads.set(table.name, loading);
    }
    return loading;
  }

  /** 色分け用の索引を作り直して、変更を通知する */
  private reindex() {
    const allTables = this.tables ?? [];
    this.tableNames = new Set(allTables.map(table => table.name.toLowerCase()));
    this.columnNames = new Set(
      allTables.flatMap(table => (table.columns ?? []).map(column => column.name.toLowerCase())),
    );
    this.onChange();
  }
}
