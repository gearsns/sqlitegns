import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'

export default defineConfig({
  // 相対パスにしておくと、サブディレクトリや静的ホスティングにそのまま置ける（CRA の homepage: "./" 相当）
  base: './',
  plugins: [solid()],
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
  optimizeDeps: {
    // sql.js は CommonJS(UMD) なので、dev では esbuild の事前バンドルで ESM に変換して default export を使えるようにする。
    // （ここを exclude にすると CJS がそのまま配信され、`default` export が無いというエラーになる）
    // wasm 本体は `sql.js/dist/sql-wasm.wasm?url` で別途配信されるので、事前バンドルの対象外で問題ない
    include: ['sql.js'],
  },
})
