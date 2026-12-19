import { createRoot } from 'solid-js'
import { createGridStore } from '../src/components/CanvasTableGrid/store/createGridStore'
// グリッドの編集ロック（isCellLocked）のうち、ストアで確かめられる部分: Ctrl+D と、範囲を埋める・消す処理でロックされたセルを飛ばす
let f = 0
const ok = (c: boolean, m: string) => {
  if (!c) f++
  console.log(c ? '✓' : '✗', m)
}
const snapshot = (store: any, rows: number, cols: number) => JSON.stringify(Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => store.getCell(r, c))))
const make = () => createGridStore({ rows: 3, cols: 3, data: [['a', 'b', 'c'], ['d', 'e', 'f'], [null, null, null]] } as never) as any

createRoot(dispose => {
  const colLocked = (_row: number, col: number) => col === 1

  // Ctrl+D: ロックされた列には書き込まず、ほかの列は埋まる
  let store = make()
  store.fillDown({ r1: 0, c1: 0, r2: 2, c2: 2 }, colLocked)
  ok(snapshot(store, 3, 3) === '[["a","b","c"],["a","e","c"],["a",null,"c"]]', 'fillDown: ロックされた列は飛ばし、ほかは埋める')

  store = make()
  store.fillDown({ r1: 0, c1: 0, r2: 2, c2: 2 })
  ok(snapshot(store, 3, 3) === '[["a","b","c"],["a","b","c"],["a","b","c"]]', 'fillDown: ロックを渡さなければ、これまでどおり全部埋める')

  // Delete / 切り取り（changeRunner.clearRange と同じ作り）: ロックされたセルは値をそのまま返す
  store = make()
  const clear = (range: any, locked: (r: number, c: number) => boolean) => store.setRangeValues(range, (r: number, c: number) => (locked(store.dataRowOf(r), c) ? store.getCell(r, c) : null))
  clear({ r1: 0, c1: 0, r2: 1, c2: 2 }, colLocked)
  ok(snapshot(store, 3, 3) === '[[null,"b",null],[null,"e",null],[null,null,null]]', '範囲を消す: ロックされた列だけ残る')

  // 貼り付け: ロックされたセルは元の値を返すので、変更として記録されない
  store = make()
  const token = store.setRangeValues({ r1: 0, c1: 1, r2: 1, c2: 1 }, (r: number, c: number) => (colLocked(store.dataRowOf(r), c) ? store.getCell(r, c) : 'X'))
  ok(token === null && snapshot(store, 3, 3) === '[["a","b","c"],["d","e","f"],[null,null,null]]', '全部ロックの範囲に貼り付けても、何も変わらない（Undo にも積まれない）')

  dispose()
})
if (f) {
  console.log(`${f} failed`)
  process.exit(1)
}
