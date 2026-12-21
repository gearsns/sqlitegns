import { test, expect } from '@playwright/test'

let errors
test.beforeEach(async ({ page }) => {
  errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto('/')
})
test.afterEach(() => expect(errors).toEqual([]))

async function openQuery(page) {
  await page.locator('.schema-menus').getByText('Query', { exact: true }).click()
}

async function run(page, sql) {
  await page.locator('.query-editor').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(sql)
  await page.getByRole('button', { name: 'Execute' }).click()
}

test('起動画面が表示される', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'sqlitegns' })).toBeVisible()
  await expect(page.locator('.ui-dropzone')).toBeVisible()
})

test('SELECT の結果が表に出る', async ({ page }) => {
  await openQuery(page)
  await run(page, "select 'hello' as greeting;")
  const canvas = page.locator('.query-results canvas').first()
  await expect(canvas).toBeVisible()
  // 表は canvas なので、先頭セルをコピーして値を確かめる（座標は行ヘッダ・列ヘッダの右下）
  await canvas.click({ position: { x: 70, y: 36 } })
  await page.keyboard.press('Control+C')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('hello')
})

test('SQL エラーが表示される', async ({ page }) => {
  await openQuery(page)
  await run(page, 'select * from no_such_table;')
  await expect(page.locator('.query-error')).toContainText('no such table')
})

test('COMMIT しなければ取り消され、すれば残る', async ({ page }) => {
  await openQuery(page)
  await run(page, 'create table t1(id integer primary key);')
  await run(page, 'select * from t1;')
  await expect(page.locator('.query-error')).toContainText('no such table')

  await run(page, 'create table t2(id integer primary key);\nCOMMIT;')
  await expect(page.locator('.schema').getByText('t2', { exact: true })).toBeVisible()
})

test('ヘルプが開く', async ({ page }) => {
  const [help] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('link', { name: 'ヘルプ' }).click(),
  ])
  await expect(help.locator('#content')).toContainText('操作マニュアル')
})
