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
