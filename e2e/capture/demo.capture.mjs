import { test, expect } from '@playwright/test'
import { openSample, button, editor, grid, openTableMenu, recordGif, caption, click, type, pause } from './helpers.mjs'

test.beforeEach(({ page }) => openSample(page))

test('紹介: SQL の実行', async ({ page }) => {
  await recordGif(page, 'demo-query', async () => {
    await caption(page, 'SQL を書いて実行')
    await click(page, page.locator('.schema-menus').getByText('Query', { exact: true }))
    await click(page, editor(page))
    await type(page, 'select * from products where price > 500;')
    await page.keyboard.press('Escape')
    await click(page, button(page, 'Execute'))
    await expect(grid(page)).toBeVisible()
    await caption(page, '結果はすぐに表で確認できます')
    await pause(page, 1500)
  })
})

test('紹介: 表の直接編集', async ({ page }) => {
  await recordGif(page, 'demo-edit', async () => {
    await caption(page, 'テーブルを右クリックして編集')
    await openTableMenu(page, 'products', { glide: true })
    await pause(page)
    await click(page, page.getByText('Open in Edit'))
    await click(page, button(page, 'Search'))
    await expect(grid(page)).toBeVisible()
    await pause(page)
    await caption(page, 'セルをダブルクリックして書き換え')
    // 2 列目（name）の 1 行目
    await click(page, grid(page), { position: { x: 135, y: 36 }, count: 2 })
    await page.keyboard.press('Control+A')
    await type(page, '万年筆')
    await page.keyboard.press('Enter')
    await pause(page)
    await caption(page, 'Commit で確定')
    await click(page, button(page, 'Commit'))
    await pause(page, 1500)
  })

  // 撮れた画が正しいことも確かめる: 検索し直して、DB に反映された値をコピーする
  await button(page, 'Search').click()
  await grid(page).click({ position: { x: 135, y: 36 } })
  await page.keyboard.press('Control+C')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('万年筆')
})
