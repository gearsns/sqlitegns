// CSV / TSV の取り込み用ユーティリティ（パーサー・区切り文字の判定・文字コード判定・型の推定）。
// 外部ライブラリは使わず、RFC 4180 に沿って「"」で囲んだ項目（中の改行・区切り文字・"" のエスケープ）を扱う。

export type DelimiterKey = 'auto' | 'comma' | 'tab' | 'semicolon' | 'pipe'

export const DELIMITERS: Record<Exclude<DelimiterKey, 'auto'>, string> = {
  comma: ',',
  tab: '\t',
  semicolon: ';',
  pipe: '|',
}

export type EncodingKey = 'auto' | 'utf-8' | 'shift_jis' | 'euc-jp' | 'utf-16le'

/** 先頭の BOM を取り除く */
export const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/**
 * バイト列を文字列にする。
 * auto: BOM があればその文字コード、なければ UTF-8 として厳密に読み、失敗したら Shift_JIS（Excel の「CSV」保存の既定）にする。
 */
export function decodeBytes(bytes: Uint8Array, encoding: EncodingKey): { text: string; encoding: Exclude<EncodingKey, 'auto'> } {
  let enc: Exclude<EncodingKey, 'auto'>
  if (encoding === 'auto') {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = 'utf-16le'
    else {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        enc = 'utf-8'
      } catch {
        enc = 'shift_jis'
      }
    }
  } else {
    enc = encoding
  }
  return { text: stripBom(new TextDecoder(enc).decode(bytes)), encoding: enc }
}

/** 先頭の数行から区切り文字を推定する。「"」の外にある候補の個数が、各行でそろっているものを選ぶ */
export function detectDelimiter(text: string): string {
  const sample = text.slice(0, 20000)
  let best = ','
  let bestScore = 0
  for (const d of Object.values(DELIMITERS)) {
    const rows = parseCsv(sample, { delimiter: d, maxRows: 10 })
    if (rows.length === 0) continue
    const counts = rows.map(r => r.length)
    const first = counts[0]
    if (first < 2) continue
    const consistent = counts.filter(c => c === first).length
    const score = consistent * 1000 + first
    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }
  return best
}

export interface ParseOptions {
  delimiter: string
  /** この行数まで読んで止める（プレビュー用） */
  maxRows?: number
}

/**
 * CSV を行 × 項目の配列にする。
 * - 「"」で囲んだ項目の中は、改行・区切り文字もそのまま項目の一部。「""」は「"」1 文字
 * - 改行は CRLF / LF / CR のどれでもよい
 * - 末尾の改行で増える空行と、完全な空行（項目が 1 つだけで空）は捨てる
 */
export function parseCsv(text: string, options: ParseOptions): string[][] {
  const { delimiter, maxRows = Infinity } = options
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let fieldStarted = false // 項目が「"」で始まっていたか（空の "" と、何も無い項目を区別する）
  const n = text.length

  const endRow = () => {
    row.push(field)
    // 空行（項目が 1 つで、空・「"」で囲まれてもいない）は捨てる。1 列だけの CSV の "" は、空文字の行として残す
    if (!(row.length === 1 && row[0] === '' && !fieldStarted)) rows.push(row)
    field = ''
    fieldStarted = false
    row = []
  }

  for (let i = 0; i < n; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field === '' && !fieldStarted) {
      inQuotes = true
      fieldStarted = true
    } else if (ch === delimiter) {
      row.push(field)
      field = ''
      fieldStarted = false
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      endRow()
      if (rows.length >= maxRows) return rows
    } else {
      field += ch
    }
  }
  // 最後の行（末尾に改行が無い場合）
  if (field !== '' || row.length > 0 || fieldStarted) endRow()
  return rows.length > maxRows ? rows.slice(0, maxRows) : rows
}

/** 見出し行から、重複・空欄のない列名を作る（空は column_N、重複は _2, _3 … を付ける） */
export function makeColumnNames(header: string[], count: number): string[] {
  const used = new Set<string>()
  const names: string[] = []
  for (let i = 0; i < count; i++) {
    const base = (header[i] ?? '').trim() || `column_${i + 1}`
    let name = base
    let seq = 2
    while (used.has(name.toLowerCase())) name = `${base}_${seq++}`
    used.add(name.toLowerCase())
    names.push(name)
  }
  return names
}

export type InferredType = 'INTEGER' | 'REAL' | 'TEXT'

const INTEGER_RE = /^[-+]?(0|[1-9]\d*)$/
const REAL_RE = /^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/

/**
 * 列ごとに型を推定する（空欄は無視）。
 * 先頭が 0 の数字（郵便番号・コードなど）や、安全に扱えない桁数の整数は、値が変わってしまうので TEXT にする。
 */
export function inferTypes(rows: string[][], columnCount: number, emptyIsNull: boolean): InferredType[] {
  const types: InferredType[] = new Array(columnCount).fill('INTEGER')
  const seen: boolean[] = new Array(columnCount).fill(false)
  for (const row of rows) {
    for (let c = 0; c < columnCount; c++) {
      if (types[c] === 'TEXT') continue
      const raw = row[c]
      if (raw === undefined) continue
      const v = raw.trim()
      if (v === '') {
        // 空欄を NULL にしないなら、空文字が入るので数値列にはできない
        if (!emptyIsNull) types[c] = 'TEXT'
        continue
      }
      seen[c] = true
      if (INTEGER_RE.test(v) && Number.isSafeInteger(Number(v)) && v === raw) continue
      if (REAL_RE.test(v) && v === raw && !/^[-+]?0\d/.test(v) && Number.isFinite(Number(v))) {
        if (types[c] === 'INTEGER') types[c] = 'REAL'
        continue
      }
      types[c] = 'TEXT'
    }
  }
  return types.map((t, c) => (seen[c] ? t : 'TEXT'))
}
