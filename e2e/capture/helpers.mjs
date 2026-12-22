import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'

export const OUT = fileURLToPath(new URL('../../docs/images/', import.meta.url))
mkdirSync(OUT, { recursive: true })

// ---------------------------------------------------------------- 操作
export const SAMPLE_SQL = `create table products(id integer primary key, name text, category text, price integer, stock integer);
insert into products(name, category, price, stock) values
 ('ボールペン', '文具', 120, 340), ('ノート A4', '文具', 180, 215), ('マグカップ', '雑貨', 980, 42),
 ('トートバッグ', '雑貨', 1500, 18), ('USB ケーブル', '家電', 650, 77), ('デスクライト', '家電', 3200, 9);
COMMIT;`

export const tableItem = (page, name) => page.locator('.schema').getByText(name, { exact: true })
export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const editor = page => page.locator('.query-editor').filter({ visible: true })
// 表の canvas だけに絞る（SQL エディタ側の canvas を拾わないように）
export const grid = page => page.locator('.query-results canvas, .edit-grid canvas').filter({ visible: true }).first()

export async function openTab(page, name) {
  // Edit は「見出し」と「項目」が同じ名前なので、後ろの方（項目）を選ぶ
  await page.locator('.schema-menus').getByText(name, { exact: true }).last().click()
}

export async function setSql(page, sql) {
  await editor(page).click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(sql)
  await page.keyboard.press('Escape') // 補完候補が写らないように閉じる
}

/** サンプルの表を作り、何もタブを開いていない状態にする */
export async function openSample(page) {
  await page.goto('/')
  await openTab(page, 'Query')
  await setSql(page, SAMPLE_SQL)
  await button(page, 'Execute').click()
  await expect(tableItem(page, 'products')).toBeVisible()
  await page.locator('.ui-tab-close').click()
}

/** 先にスクロールを済ませてから右クリックする（直後にスクロールが起きると、メニューが閉じるため） */
export async function openTableMenu(page, name, { glide = false } = {}) {
  const item = tableItem(page, name)
  await item.scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const box = await item.boundingBox()
  const x = box.x + 30
  const y = box.y + box.height / 2
  await page.mouse.move(x, y, { steps: glide ? 25 : 1 })
  await page.mouse.click(x, y, { button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
}

// ---------------------------------------------------------------- 静止画
/** target を赤枠と番号で示す */
export async function mark(page, target, label) {
  const box = await target.boundingBox()
  await page.evaluate(({ box, label }) => {
    const left = Math.max(box.x - 4, 2)
    const top = Math.max(box.y - 4, 2)
    const width = Math.min(box.x + box.width + 4, innerWidth - 2) - left
    const height = Math.min(box.y + box.height + 4, innerHeight - 2) - top
    const frame = document.createElement('div')
    frame.className = 'cap-mark'
    frame.style.cssText = `position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;border:3px solid #e5484d;border-radius:6px;left:${left}px;top:${top}px;width:${width}px;height:${height}px`
    const badge = document.createElement('span')
    badge.textContent = label
    badge.style.cssText = `position:absolute;${height < 60 ? 'right:-14px;top:-14px' : 'right:4px;bottom:4px'};width:24px;height:24px;border-radius:12px;background:#e5484d;color:#fff;font:bold 14px/24px sans-serif;text-align:center`
    frame.append(badge)
    document.body.append(frame)
  }, { box, label })
}

export async function shot(page, name) {
  await page.mouse.move(0, 0)
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: 'disabled', caret: 'hide' })
  await page.evaluate(() => document.querySelectorAll('.cap-mark').forEach(e => e.remove()))
}

// ---------------------------------------------------------------- 動画
/** 録画にはマウスが写らないので、画面に描く */
async function showCursor(page) {
  await page.evaluate(() => {
    const c = document.createElement('div')
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:20px;height:28px'
    c.innerHTML = '<svg width="20" height="28" viewBox="0 0 20 28"><path d="M2 2v20l5-5 4 9 4-2-4-8h7z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>'
    document.body.append(c)
    addEventListener('mousemove', e => { c.style.transform = `translate(${e.clientX - 2}px,${e.clientY - 2}px)` }, true)
    addEventListener('mousedown', e => {
      const r = document.createElement('div')
      r.style.cssText = `position:fixed;z-index:2147483646;pointer-events:none;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:18px;background:rgba(255,170,0,.45)`
      document.body.append(r)
      r.animate([{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1)', opacity: 0 }], 450).onfinish = () => r.remove()
    }, true)
  })
}

/** 字幕（画面を隠さないよう、ヘッダーの中央に出す） */
export async function caption(page, text) {
  await page.evaluate(text => {
    let el = document.getElementById('cap-caption')
    if (!el) {
      el = document.createElement('div')
      el.id = 'cap-caption'
      el.style.cssText = 'position:fixed;left:50%;top:5px;transform:translateX(-50%);z-index:2147483645;pointer-events:none;white-space:nowrap;padding:6px 24px;border-radius:24px;background:#ffd666;color:#111;font:bold 18px/1.5 sans-serif'
      document.body.append(el)
    }
    el.textContent = text
  }, text)
}

export const pause = (page, ms = 800) => page.waitForTimeout(ms)

/** マウスを滑らせてから押す。position は要素の左上からの座標 */
export async function click(page, target, { position, count = 1 } = {}) {
  await target.waitFor()
  const box = await target.boundingBox()
  const x = box.x + (position?.x ?? box.width / 2)
  const y = box.y + (position?.y ?? box.height / 2)
  await page.mouse.move(x, y, { steps: 25 })
  await pause(page, 200)
  await page.mouse.click(x, y, { clickCount: count, delay: 60 })
}

export const type = (page, text) => page.keyboard.type(text, { delay: 60 })

/** scenario の実行中を録画して、docs/images/<name>.gif にする（ffmpeg が必要） */
export async function recordGif(page, name, scenario, { width = 880, fps = 10 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cap-'))
  const frames = []
  await showCursor(page)
  await page.mouse.move(550, 340)
  await page.screencast.start({
    quality: 95,
    size: page.viewportSize(),
    onFrame: ({ data }) => {
      const file = resolve(dir, `${String(frames.length).padStart(5, '0')}.jpg`)
      writeFileSync(file, data)
      frames.push({ file, at: Date.now() })
    },
  })
  try {
    await scenario()
    await pause(page, 500)
  } finally {
    await page.screencast.stop()
  }
  try {
    // フレームは画面が変わったときだけ届くので、次のフレームまでの時間を表示時間にする
    const end = Date.now() + 2000 // 最後の画面は 2 秒止める
    const list = frames.map((f, i) => `file '${f.file.replaceAll('\\', '/')}'\nduration ${((frames[i + 1]?.at ?? end) - f.at) / 1000}`)
    list.push(`file '${frames.at(-1).file.replaceAll('\\', '/')}'`)
    writeFileSync(join(dir, 'list.txt'), list.join('\n'))
    execFileSync(process.env.FFMPEG ?? 'ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'),
      '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
      join(OUT, `${name}.gif`),
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
