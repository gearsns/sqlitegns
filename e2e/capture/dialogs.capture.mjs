import { createRequire } from 'node:module'
import { test, expect } from '@playwright/test'
import { SAMPLE_SQL, openSample, openTableMenu, button, shot } from './helpers.mjs'

// sql.js は本体側の node_modules のものを使う
const initSqlJs = createRequire(new URL('../../package.json', import.meta.url))('sql.js')

/** 比較相手の DB: サンプルに、行とスキーマの変更を加えたもの */
async function makeOtherDb() {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.run(SAMPLE_SQL.replace('COMMIT;', '')) // トランザクション外なので COMMIT は除く
  db.run(`
    alter table products add column note text;
    update products set price = 150 where name = 'ボールペン';
    update products set stock = 30 where name = 'マグカップ';
    delete from products where name = 'USB ケーブル';
    insert into products(name, category, price, stock) values ('モバイルバッテリー', '家電', 2400, 25);
    create index idx_products_category on products(category);
    create table suppliers(id integer primary key, name text not null);
  `)
  const buffer = Buffer.from(db.export())
  db.close()
  return { name: 'products_new.db', mimeType: 'application/octet-stream', buffer }
}

test.use({ viewport: { width: 1100, height: 800 } })
test.beforeEach(({ page }) => openSample(page))

test('DB の差分比較とスキーマ差分', async ({ page }) => {
  const tools = page.locator('.schema-menus')
  await tools.getByText('Tools', { exact: true }).click()
  await tools.getByText('Compare DB', { exact: true }).click()

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'ファイルを選ぶ…' }).last().click(),
  ])
  await chooser.setFiles(await makeOtherDb())

  // 行の差分
  await page.locator('.diff-dlg').getByText('products', { exact: true }).first().click()
  await expect(page.locator('.diff-dlg canvas').first()).toBeVisible()
  await shot(page, 'diff-rows')

  // スキーマ差分
  await page.locator('.diff-tabs').getByText('スキーマ差分').click()
  await expect(page.locator('.diff-schema-list')).toContainText('note')
  await shot(page, 'diff-schema')
})

test('DDL エディタ', async ({ page }) => {
  await openTableMenu(page, 'products')
  await page.getByRole('menuitem', { name: 'Edit DDL' }).click()
  await expect(page.locator('.ddl-tabs')).toBeVisible()
  await button(page, '＋ 列を追加').click()
  const dialog = page.locator('.ddl-tabs').locator('xpath=ancestor::*[@role="dialog"]')
  await dialog.locator('table tbody tr').last().locator('input').first().fill('note')
  // 入力が画面下の SQL に反映されたことを確かめてから撮る
  await expect.poll(() => dialog.evaluate(el => el.innerText + [...el.querySelectorAll('textarea')].map(t => t.value).join())).toContain('ADD COLUMN note')
  // 列の一覧を先頭まで戻す
  await dialog.evaluate(el => el.querySelectorAll('*').forEach(e => { e.scrollTop = 0 }))
  await shot(page, 'ddl-editor')
})
