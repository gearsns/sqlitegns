import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// package.json の version をビルド時にアプリへ埋め込む（バージョンの二重管理を避ける）
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as { version: string }

export default defineConfig({
  // 相対パスにしておくと、サブディレクトリや静的ホスティングにそのまま置ける（CRA の homepage: "./" 相当）
  base: './',
  plugins: [solid()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    // アプリ本体とヘルプ（help.html）の2ページ構成
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        help: resolve(__dirname, 'help.html'),
      },
    },
  },
  optimizeDeps: {
    // sql.js は CommonJS(UMD) なので、dev では esbuild の事前バンドルで ESM に変換して default export を使えるようにする。
    // （ここを exclude にすると CJS がそのまま配信され、`default` export が無いというエラーになる）
    // wasm 本体は `sql.js/dist/sql-wasm.wasm?url` で別途配信されるので、事前バンドルの対象外で問題ない
    include: ['sql.js'],
  },
})
