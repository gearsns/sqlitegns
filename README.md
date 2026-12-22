# sqlitegns

sqlitegns は、SQLite のデータベースをブラウザだけで操作できるツールです。\
ファイルの中身は、すべてブラウザ内で処理します。

![SQL を実行する操作](docs/images/demo-query.gif)

## 主な機能

### 複数の SQL をまとめて実行

SQL をまとめて実行すると、結果が文ごとに別々の表で表示されます。

![複数の実行結果](docs/images/multi-result.png)

### Excel のような表編集

テーブルの内容を、表の上で直接編集できます。

![表を直接編集する操作](docs/images/demo-edit.gif)

### 結果を Excel に出力

結果の表は、Excel ファイルとして保存できます。

![Excel ボタンの位置](docs/images/export-excel.png)

### SQL を Memo に保存

よく使う SQL は **Memo** に保存して、あとから開き直せます。\
エディタで SQL を選択するか、各結果の上にある **Memo** ボタンを押します。

保存した SQL は **Memo** タブに一覧表示されます。\
メモの追記、検索、コピー、削除ができ、新しい Query タブでも開けます。\
保存先はブラウザの IndexedDB です。

### CSV / TSV の取り込み

**Tools → Import CSV/TSV** から、新しいテーブルや既存のテーブルに取り込めます。\
`.csv` や `.tsv` のファイルは、ドロップ領域に置いても取り込めます。

区切り文字と文字コードは自動で判定します。\
対応する文字コードは、UTF-8、Shift_JIS、EUC-JP、UTF-16 です。\
1行でも失敗すると、取り込み全体を取り消します。

### データベースの比較

**Tools → Compare DB** で別の `.db` ファイルを選ぶと、違いを確認できます。

- 行の差分は、テーブルごとに追加・削除・変更を色分けして表示します。\
  変更されたセルは `旧 → 新` の形です。
- スキーマ差分では、列、型、制約、キー、インデックス、トリガー、ビューを比べます。
- 行は主キーで突き合わせます。\
  比較に使う列は、自由に選び直せます。
- 片方をもう片方に合わせる SQL を作れます。\
  適用の向きは入れ替えられます。

### SQL を書かずにテーブル定義を編集

**Tools → New Table** で、テーブルを新しく作れます。\
既存のテーブルは、右クリックして **Edit DDL** を選びます。

列、主キー、外部キー、各種の制約、インデックス、トリガーを設定できます。\
実行される SQL は、いつでも画面で確認できます。

簡単な変更には `ALTER TABLE` を使います。\
それ以外は、SQLite が推奨する手順でテーブルを作り直します。\
データや ROWID、連番、インデックス、トリガーは引き継がれます。\
途中でエラーが起きた場合は、すべて取り消します。

### データベースの縮小

**Tools → Vacuum** で、不要な空き領域を詰められます。\
実行の前後で、サイズを確認できます。\
ファイルへの反映には **Save** が必要です。

## 使ってみる

最新版は、次のページですぐに使えます。

<https://gearsns.github.io/sqlitegns/index.html>

詳しい使い方は [操作マニュアル](docs/manual.md) を参照してください。\
アプリでは、画面上部の **ヘルプ** から開けます。

## 開発

Node.js 20 以上と [pnpm](https://pnpm.io) が必要です。\
npm と yarn は、`preinstall` スクリプトで拒否されます。

```sh
pnpm install
pnpm dev        # 開発サーバーを起動
pnpm typecheck  # 型チェックのみ
pnpm build      # 型チェックと本番ビルド（出力先: dist/）
pnpm preview    # ビルド結果を確認
```

画像と GIF の作り直し方は、[e2e の README](e2e/README.md) を参照してください。

## デプロイ

`main` ブランチに push すると、GitHub Actions が自動で公開します。\
ワークフローは `.github/workflows/deploy.yml` です。\
`dist/` をビルドして、GitHub Pages に公開します。

有効にするには、**Settings → Pages → Source** を **GitHub Actions** にします。

## 使用技術

- [SolidJS](https://www.solidjs.com)
- [Vite](https://vitejs.dev)
- [TypeScript](https://www.typescriptlang.org)
- [sql.js](https://github.com/sql-js/sql.js/)
- [dexie](https://dexie.org)
- [exceljs](https://github.com/exceljs/exceljs)
- [highlight.js](https://highlightjs.org)

表の部品、SQL エディタ、画面部品は、このリポジトリで自作しています。
