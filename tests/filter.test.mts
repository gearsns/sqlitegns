import { createRoot } from 'solid-js'
import { createGridStore } from '../src/components/CanvasTableGrid/store/createGridStore'
import { byColumn } from '../src/components/CanvasTableGrid/lib/sortComparators'
// 列ヘッダのフィルター（Excel のオートフィルター風）のうち、ストアで確かめられる部分:
// 絞り込み・隠れた行のデータ保持・編集しても再適用まで消えない・Undo/Redo・ソート・自動追加行・0 行の拒否
// ※ solid-js はブラウザ版（リアクティブ）で読み込む必要があるので、`tsx --conditions=browser` で実行する
let f = 0
const ok = (c: boolean, m: string) => {
  if (!c) f++
  console.log(c ? '✓' : '✗', m)
}

const DATA = [
  ['A', 1],
  ['B', 2],
  ['A', 3],
  ['C', 4],
  ['B', 5],
  [null, null], // 入力用の空行（常に見せる）
]
const SPARE_FROM = 5
const make = (opts: { keep?: boolean; filter?: boolean } = {}) =>
  createGridStore({
    rows: DATA.length,
    cols: 2,
    data: DATA.map(r => [...r]),
    autoAppendRows: 1,
    filter: opts.filter === false ? undefined : opts.keep === false ? true : { keepRow: (d: number) => d >= SPARE_FROM },
  } as never) as any
const shownRows = (s: any) => Array.from({ length: s.rows }, (_, r) => s.dataRowOf(r))

createRoot(dispose => {
  // ---- 値の一覧 ----
  let s = make()
  ok(s.filterEnabled === true && s.filterActive() === false, 'filter 指定あり: 使える・最初は条件なし')
  const vals = s.columnFilterValues(0)
  ok(JSON.stringify(vals.map((v: any) => [v.label, v.count])) === '[["A",2],["B",2],["C",1]]', '値の一覧: 値・件数・昇順（常に見せる空行の NULL は含めない）')

  // ---- 絞り込み ----
  ok(s.setColumnFilter(0, new Set(['A'])) === true, '列 0 を A だけにする')
  ok(JSON.stringify(shownRows(s)) === '[0,2,5]', '見える行 = A の行（0,2）と常に見せる空行（5）')
  ok(s.rows === 3 && s.totalRows === 6, '見える行数 3 / 全データ行 6（隠れた行のデータは残る）')
  ok(s.displayRowOf(1) === -1 && s.displayRowOf(2) === 1, '隠れた行の表示行は -1、見える行は詰まる')
  ok(s.getCell(1, 1) === 3 && s.getDataCell(1, 0) === 'B', '表示行 1 = データ行 2。隠れたデータ行 1 の値も読める')
  ok(s.rowHeaderLabel(1) === '3', '行ヘッダはデータ行の番号（Excel と同じ。番号が飛ぶ）')
  ok(s.isColumnFiltered(0) && !s.isColumnFiltered(1), '条件が付いた列だけ isColumnFiltered')
  ok(JSON.stringify(s.columnFilterValues(1).map((v: any) => v.key)) === '["1","3"]', '他の列の値の一覧は、絞り込まれた行だけが対象（連動）')

  // ---- 編集しても、再適用するまで消えない ----
  s.setCellValue(1, 1, 99)
  ok(s.getDataCell(2, 1) === 99, '表示行への編集は、対応するデータ行に入る')
  s.setCellValue(0, 0, 'Z')
  ok(s.getDataCell(0, 0) === 'Z' && s.rows === 3, '条件から外れる編集をしても、その場では消えない')
  ok(s.reapplyFilter() === true && JSON.stringify(shownRows(s)) === '[2,5]', '再適用すると、条件から外れた行が隠れる')
  ok(s.getDataCell(0, 0) === 'Z' && s.totalRows === 6, '隠れた行のデータは残っている')

  // ---- Undo / Redo（隠れた行を含む） ----
  s.undo() // 'Z' → 'A'（データ行 0 は隠れている）
  ok(s.getDataCell(0, 0) === 'A', '隠れている行の編集も Undo で戻る')
  ok(JSON.stringify(shownRows(s)) === '[2,5]', 'Undo しても見える行は自動では変わらない（再適用するまで）')
  s.reapplyFilter()
  ok(JSON.stringify(shownRows(s)) === '[0,2,5]', '再適用すると、戻った行が見える')
  s.redo()
  ok(s.getDataCell(0, 0) === 'Z', 'Redo も隠れていても効く')
  s.undo()

  // ---- 選択は動かさない（隠れている行だけの Undo） ----
  s = make()
  s.setCellValue(1, 1, 77) // データ行 1（B）を、フィルターの前に編集
  s.setColumnFilter(0, new Set(['A'])) // B は隠れる
  s.selectCell(1, 0)
  const before = JSON.stringify(s.activeCell())
  s.undo()
  ok(s.getDataCell(1, 1) === 2, '隠れた行だけの編集も Undo で戻る')
  ok(JSON.stringify(s.activeCell()) === before, '見えていない行にカーソルが飛ばない')

  // ---- ソート（見えている行どうしの間だけ） ----
  s = make()
  s.setColumnFilter(0, new Set(['A', 'B'])) // 0,1,2,4 と空行 5
  s.sortRows(byColumn(1, 'desc'))
  ok(JSON.stringify(shownRows(s)) === '[0,1,2,4,5]', 'ソート後も見える行の顔ぶれは同じ')
  ok(JSON.stringify([0, 1, 2, 3, 4].map(r => s.getDataCell(r, 1))) === '[5,3,2,4,1]', 'ソートは見えている行どうしの間だけ。隠れた行（データ行 3）は動かない')
  s.undo()
  ok(JSON.stringify([0, 1, 2, 3, 4].map(r => s.getDataCell(r, 1))) === '[1,2,3,4,5]', 'ソートは Undo で元に戻る')

  // ---- 自動で行が増える（入力用の空行への入力）・Undo ----
  s = make()
  s.setColumnFilter(0, new Set(['A']))
  const total = s.totalRows
  s.setCellValue(s.rows - 1, 0, 'N') // 空行（見えている最後の行）に入力
  ok(s.totalRows === total + 1 && JSON.stringify(shownRows(s)) === '[0,2,5,6]', '空行に入力すると行が増え、新しい行は条件に関係なく見える')
  s.undo()
  ok(s.totalRows === total && JSON.stringify(shownRows(s)) === '[0,2,5]', 'Undo で増えた行が取り除かれ、見える行からも外れる')
  s.redo()
  ok(JSON.stringify(shownRows(s)) === '[0,2,5,6]', 'Redo で再び見える')

  // ---- 範囲操作は見えている行だけ ----
  s = make()
  s.setColumnFilter(0, new Set(['A']))
  s.clearRange({ r1: 0, c1: 1, r2: 1, c2: 1 })
  ok(s.getDataCell(0, 1) === null && s.getDataCell(2, 1) === null && s.getDataCell(1, 1) === 2, '範囲を消しても、隠れた行（データ行 1）は消えない')
  s.fillDown({ r1: 0, c1: 0, r2: 1, c2: 0 })
  ok(s.getDataCell(1, 0) === 'B', 'Ctrl+D も、隠れた行には書き込まない')

  // ---- 複数列は AND ----
  s = make()
  s.setColumnFilter(0, new Set(['A', 'B']))
  s.setColumnFilter(1, new Set(['1', '5']))
  ok(JSON.stringify(shownRows(s)) === '[0,4,5]', '複数の列の条件は AND')
  s.setColumnFilter(0, null)
  ok(!s.isColumnFiltered(0) && JSON.stringify(shownRows(s)) === '[0,4,5]', '列 0 の条件を外しても、列 1 の条件は残る')
  s.clearFilters()
  ok(!s.filterActive() && s.rows === s.totalRows, 'すべて解除すると全行が見える')

  // ---- previewFilterCount ----
  s = make()
  ok(s.previewFilterCount(0, new Set(['C'])) === 2 && s.rows === 6, '適用前の見込みの行数（C の行 + 空行）。適用はしない')

  // ---- 0 行になる条件は適用しない（keepRow なし） ----
  s = make({ keep: false })
  ok(s.setColumnFilter(0, new Set(['none'])) === false && s.rows === 6 && !s.filterActive(), '一致する行がない条件は適用しない')
  ok(s.setColumnFilter(0, new Set(['C'])) === true && s.rows === 1, '1 行だけ残る条件は適用できる')

  // ---- replaceData で条件は外れる ----
  s = make()
  s.setColumnFilter(0, new Set(['A']))
  s.replaceData([['x', 1], ['y', 2]])
  ok(!s.filterActive() && s.rows === 2, 'データを差し替えたらフィルターは外れる')

  // ---- filter 未指定 ----
  s = make({ filter: false })
  ok(s.filterEnabled === false && s.setColumnFilter(0, new Set(['A'])) === false && s.rows === 6, 'filter を指定しなければ使えない（従来どおり）')

  dispose()
})
if (f) {
  console.log(`${f} failed`)
  process.exit(1)
}
