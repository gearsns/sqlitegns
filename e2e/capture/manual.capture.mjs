import { test, expect } from '@playwright/test'
import { openSample, openTab, setSql, button, editor, grid, openTableMenu, mark, shot } from './helpers.mjs'

test.beforeEach(({ page }) => openSample(page))

test('画面構成', async ({ page }) => {
  await openTab(page, 'Query')
  await mark(page, page.locator('.schema-menus'), '1')
  await mark(page, page.locator('.ui-tabs'), '2')
  await shot(page, 'overview')
})

test('Query の実行結果', async ({ page }) => {
  await openTab(page, 'Query')
  await setSql(page, 'select name, category, price from products where price >= 900;')
  await button(page, 'Execute').click()
  await expect(grid(page)).toBeVisible()
  await mark(page, button(page, 'Execute'), '1')
  await mark(page, editor(page), '2')
  await shot(page, 'query-result')
})

test('テーブルの右クリックメニュー', async ({ page }) => {
  await openTableMenu(page, 'products')
  await shot(page, 'table-menu')
})

test('Edit タブ', async ({ page }) => {
  await openTableMenu(page, 'products')
  await page.getByText('Open in Edit').click()
  await button(page, 'Search').click()
  await expect(grid(page)).toBeVisible()
  await shot(page, 'edit-tab')
})

test('複数の結果と Excel 出力', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await openTab(page, 'Query')
  await setSql(page, "select name, price from products where price >= 900;\nselect category, sum(stock) as stock from products group by category;")
  await button(page, 'Execute').click()
  await expect(grid(page)).toBeVisible()
  await shot(page, 'multi-result')
  await mark(page, button(page, 'Excel').first(), '1')
  await shot(page, 'export-excel')
})
