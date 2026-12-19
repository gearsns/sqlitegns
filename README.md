# sqlitegns

Sqlitegns is a tool for full client-side manipulation of SQLite databases.

# Feature

- run multiple SQL queries against a database and display each query results in a separate table.

![](image/multi_result.png)

- Edit database tables in an EXCEL-like editor.

![](image/edit.png)

- Export result sets to EXCEL files.

![](image/export_excel.png)

- Save queries to a **Memo** and reopen them later. Select SQL in the editor (or use the Memo button on each result) and click **Memo**; saved queries are listed in the **Memo** tab, where you can add a note, search, copy, reopen in a new Query tab, or delete them. Memos are stored in the browser (IndexedDB).

- Import CSV / TSV files into a new or an existing table (**Tools → Import CSV/TSV**, or drop a `.csv` / `.tsv` file on the drop area). The delimiter and the character encoding (UTF-8 / Shift_JIS / EUC-JP / UTF-16) are detected automatically, and the whole import is rolled back if any row fails.

- Compare two databases (**Tools → Compare DB**): pick another `.db` file and see added / removed / changed rows per table, plus a **schema diff** tab (added / dropped columns, type / `NOT NULL` / `DEFAULT` changes, keys, indexes, triggers, views) with a SQL script that brings the schema in line (color-coded, changed cells shown as `old → new`). Rows are matched by primary key (or any columns you choose). It generates a SQL script (INSERT / UPDATE / DELETE) that turns one side into the other, and the direction can be flipped.
- Edit table definitions without writing SQL (**Tools → New Table**, or right-click a table → **Edit DDL**): columns, primary keys, `AUTOINCREMENT`, `NOT NULL` / `UNIQUE` / `DEFAULT` / `COLLATE` / `CHECK`, generated columns, foreign keys, indexes (including expression and partial indexes) and triggers. The SQL that will run is always shown. Simple changes use `ALTER TABLE`; everything else uses SQLite's recommended table-rebuild procedure (data, ROWIDs, `AUTOINCREMENT` counters, indexes and triggers are carried over). Everything runs in one transaction and is rolled back on error.
- Shrink the database with **Tools → Vacuum**: it shows the current size and how much can be reclaimed, runs `VACUUM`, and reports the size before and after. (Changes reach the file when you **Save**.)

# Quick Start

You can use the latest release of sqlitegns from [https://gearsns.github.io/sqlitegns/index.html](https://gearsns.github.io/sqlitegns/index.html).

# Development

Requirements: Node.js 20 or later and [pnpm](https://pnpm.io) (npm / yarn are rejected by the `preinstall` script).

```sh
pnpm install
pnpm dev        # start the dev server
pnpm typecheck  # type check only
pnpm build      # type check + production build (output: dist/)
pnpm preview    # preview the production build
```

# Deployment

Pushing to `main` triggers the GitHub Actions workflow (`.github/workflows/deploy.yml`), which builds the app and publishes `dist/` to GitHub Pages.
To enable it, set **Settings → Pages → Source** to **GitHub Actions**.

# Components

Built with:

- [SolidJS](https://www.solidjs.com)
- [Vite](https://vitejs.dev)
- [TypeScript](https://www.typescriptlang.org)

Libraries:

- [sql.js](https://github.com/sql-js/sql.js/)
- [dexie](https://dexie.org)
- [exceljs](https://github.com/exceljs/exceljs)
- [highlight.js](https://highlightjs.org)

The Excel-like canvas grid (`CanvasTableGrid`), the SQL editor (`sql-editor`) and the UI parts (splitter, modal, menu, etc.) are implemented in this repository.
# Help

The in-app **ヘルプ** link (header) opens `help.html` in a new browser tab. Its content is rendered from `docs/manual.md` at build time, so edit that file to update the manual.
