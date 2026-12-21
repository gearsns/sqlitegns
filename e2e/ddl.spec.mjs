import { test, expect } from '@playwright/test'

// DDL エディタ（Tools → New Table / New View、右クリック → Edit DDL / Drop）の e2e テスト。
// 画面の表示だけでなく、適用後の DB の中身を Query タブの SELECT で確かめる。

let errors
test.beforeEach(async ({ page }) => {
  errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto('/')
  await page.locator('.schema-menus').getByText('Query', { exact: true }).click()
})
test.afterEach(() => expect(errors).toEqual([]))

// ---------------------------------------------------------------- ヘルパー

const pane = page => page.locator('.ui-tab-pane:visible')
const dialog = page => page.getByRole('dialog')
const sqlPreview = page => dialog(page).locator('.ddl-sql')
const mode = page => dialog(page).locator('.ddl-mode')
const issues = page => dialog(page).locator('.ddl-issues')
const nameInput = page => dialog(page).locator('.ddl-name')
const okButton = page => dialog(page).locator('.ui-modal-footer .ui-btn-primary')
const tree = (page, name) => page.locator('.schema-menus .ui-menu-submenu-title').getByText(name, { exact: true })
const tab = (page, label) => dialog(page).locator('.ddl-tabs button', { hasText: label }).click()
const toast = (page, type) => page.locator(`.ui-toast-${type}`)

async function run(page, sql) {
  await pane(page).locator('.query-editor').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(sql)
  await pane(page).getByRole('button', { name: 'Execute' }).click()
}

/** テストの前提になるテーブルなどを作って確定する */
async function setup(page, sql) {
  await run(page, `${sql}\nCOMMIT;`)
  await expect(pane(page).locator('.query-error')).toHaveCount(0)
}

/** 1 行 1 列の SELECT の値を読む（結果表は canvas なので、先頭セルをコピーする） */
async function value(page, select) {
  await run(page, `${select};`)
  const canvas = pane(page).locator('.query-results canvas').first()
  await expect(canvas).toBeVisible()
  await page.evaluate(() => navigator.clipboard.writeText('__none__'))
  await canvas.click({ position: { x: 70, y: 36 } })
  await page.keyboard.press('Control+C')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('__none__')
  return (await page.evaluate(() => navigator.clipboard.readText())).trim()
}

const columnsOf = (page, table) => value(page, `select group_concat(name) from pragma_table_info('${table}')`)

async function tools(page, item) {
  const entry = page.locator('.schema-menus').getByText(item, { exact: true })
  // Tools はクリックのたびに開閉するので、閉じているときだけ開く
  if (!(await entry.isVisible())) await page.locator('.schema-menus').getByText('Tools', { exact: true }).click()
  await entry.click()
}

async function contextMenu(page, name, item) {
  // ContextMenu はスクロールで閉じるため、先にスクロールし、scroll イベントが流れてから右クリックする
  await tree(page, name).scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await tree(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: item }).click()
}

/** 列タブの i 番目（0 始まり）の行 */
function column(page, i) {
  const cell = n => dialog(page).locator('.ddl-grid tbody tr:not(.ddl-sub)').nth(i).locator('td').nth(n)
  return {
    name: cell(1).locator('input'),
    type: cell(2).locator('input'),
    pk: cell(3).locator('input'),
    ai: cell(4).locator('input'),
    notNull: cell(5).locator('input'),
    unique: cell(6).locator('input'),
    default: cell(7).locator('input'),
    remove: cell(8).getByTitle('この列を削除'),
  }
}

async function addColumn(page, index, name, type) {
  await dialog(page).getByRole('button', { name: '＋ 列を追加' }).click()
  await column(page, index).name.fill(name)
  if (type) await column(page, index).type.fill(type)
}

async function apply(page) {
  await okButton(page).click()
  await expect(dialog(page)).toHaveCount(0)
}

const BASE = `
create table t(id integer primary key, name text, qty text);
insert into t values (1,'apple','10'), (2,'banana','20');`

// ---------------------------------------------------------------- 新規テーブル

test.describe('テーブルの新規作成', () => {
  test.beforeEach(async ({ page }) => tools(page, 'New Table'))

  test('列と NOT NULL / UNIQUE / DEFAULT を指定して作成できる', async ({ page }) => {
    await nameInput(page).fill('users')
    await addColumn(page, 1, 'email', 'TEXT')
    await column(page, 1).notNull.check()
    await column(page, 1).unique.check()
    await addColumn(page, 2, 'score', 'INTEGER')
    await column(page, 2).default.fill('100')
    await expect(mode(page)).toContainText('CREATE TABLE')
    await expect(sqlPreview(page)).toHaveValue(/CREATE TABLE users/)
    await apply(page)

    await expect(toast(page, 'success')).toContainText('テーブルを作成しました')
    await expect(tree(page, 'users')).toBeVisible()
    expect(await columnsOf(page, 'users')).toBe('id,email,score')
    await setup(page, "insert into users(email) values ('a@example.com');")
    expect(await value(page, 'select score from users')).toBe('100')
    await run(page, "insert into users(email) values ('a@example.com');")
    await expect(pane(page).locator('.query-error')).toContainText('UNIQUE constraint failed')
  })

  test('複合主キーと WITHOUT ROWID / STRICT を指定できる', async ({ page }) => {
    await nameInput(page).fill('pairs')
    await column(page, 0).ai.uncheck()
    await column(page, 0).name.fill('a')
    await addColumn(page, 1, 'b', 'INTEGER')
    await column(page, 1).pk.check()
    await dialog(page).getByLabel('WITHOUT ROWID').check()
    await dialog(page).getByLabel('STRICT').check()
    await expect(sqlPreview(page)).toHaveValue(/PRIMARY KEY \(a, b\)/)
    await apply(page)

    const sql = await value(page, "select instr(sql,'WITHOUT ROWID')>0 and instr(sql,'STRICT')>0 from sqlite_master where name='pairs'")
    expect(sql).toBe('1')
    expect(await value(page, "select group_concat(pk) from pragma_table_info('pairs')")).toBe('1,2')
  })

  test('外部キー・インデックス・トリガーも一緒に作成できる', async ({ page }) => {
    await dialog(page).getByRole('button', { name: '閉じる' }).click()
    await setup(page, 'create table parent(id integer primary key);')
    await tools(page, 'New Table')
    await nameInput(page).fill('child')
    await addColumn(page, 1, 'pid', 'INTEGER')

    await tab(page, '外部キー・制約')
    await dialog(page).getByRole('button', { name: '＋ 外部キーを追加' }).click()
    const card = dialog(page).locator('.ddl-card')
    await card.locator('select').nth(0).selectOption('parent')
    await card.locator('select').nth(1).selectOption('CASCADE')
    await card.locator('.ddl-pair select').nth(0).selectOption({ label: 'pid' })
    await card.locator('.ddl-pair select').nth(1).selectOption('id')

    await tab(page, 'インデックス')
    await dialog(page).getByRole('button', { name: '＋ インデックスを追加' }).click()
    await dialog(page).locator('.ddl-card .ddl-pair select').selectOption({ label: 'pid' })
    await dialog(page).locator('.ddl-card').getByLabel('UNIQUE').check()

    await tab(page, 'トリガー')
    await dialog(page).getByRole('button', { name: '＋ トリガーを追加' }).click()
    await apply(page)

    expect(await value(page, `select "table"||','||"from"||','||"to"||','||on_delete from pragma_foreign_key_list('child')`)).toBe('parent,pid,id,CASCADE')
    expect(await value(page, `select "unique" from pragma_index_list('child') where name='idx_child_1'`)).toBe('1')
    expect(await value(page, "select name from sqlite_master where type='trigger' and tbl_name='child'")).toBe('trg_child_after_insert')
  })

  test('閉じると何も作られない', async ({ page }) => {
    await nameInput(page).fill('nothing')
    await dialog(page).getByRole('button', { name: '閉じる' }).click()
    expect(await value(page, "select count(*) from sqlite_master where name='nothing'")).toBe('0')
  })
})

// ---------------------------------------------------------------- 入力チェック

test.describe('入力チェック', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page, 'create table existing(id integer);')
    await tools(page, 'New Table')
  })

  const expectError = async (page, text) => {
    await expect(issues(page)).toContainText(text)
    await expect(okButton(page)).toBeDisabled()
  }

  test('テーブル名が空・重複・予約名なら作成できない', async ({ page }) => {
    await expectError(page, 'テーブル名を入力してください')
    await nameInput(page).fill('EXISTING')
    await expectError(page, 'すでにあります')
    await nameInput(page).fill('sqlite_x')
    await expectError(page, '「sqlite_」で始まる名前は使えません')
    await nameInput(page).fill('ok_name')
    await expect(okButton(page)).toBeEnabled()
  })

  test('列名の重複（大文字小文字違い）・列なしはエラー', async ({ page }) => {
    await nameInput(page).fill('t')
    await addColumn(page, 1, 'ID')
    await expectError(page, '重複しています')
    await column(page, 1).remove.click()
    await column(page, 0).remove.click()
    await expectError(page, '列が 1 つもありません')
  })

  test('STRICT で使えない型・WITHOUT ROWID と AUTOINCREMENT の併用はエラー', async ({ page }) => {
    await nameInput(page).fill('t')
    await addColumn(page, 1, 'memo', 'VARCHAR(10)')
    await dialog(page).getByLabel('STRICT').check()
    await expectError(page, 'STRICT テーブルの列の型は')
    await dialog(page).getByLabel('STRICT').uncheck()
    await dialog(page).getByLabel('WITHOUT ROWID').check()
    await expectError(page, 'AUTOINCREMENT を付けられません')
  })

  test('SQL の誤りは適用時にエラーになり、何も残らない', async ({ page }) => {
    await nameInput(page).fill('broken')
    await column(page, 0).default.fill('no_such(')
    await okButton(page).click()
    await expect(toast(page, 'error')).toContainText('適用できませんでした')
    await expect(dialog(page)).toBeVisible()
    await dialog(page).getByRole('button', { name: '閉じる' }).click()
    expect(await value(page, "select count(*) from sqlite_master where name='broken'")).toBe('0')
  })
})

// ---------------------------------------------------------------- 既存テーブルの変更

test.describe('テーブルの変更', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page, BASE)
    await contextMenu(page, 't', 'Edit DDL')
  })

  test('変更が無ければ適用できない', async ({ page }) => {
    await expect(mode(page)).toHaveText('変更なし')
    await expect(okButton(page)).toBeDisabled()
  })

  test('列の追加は ALTER TABLE になり、既存の行に DEFAULT が入る', async ({ page }) => {
    await addColumn(page, 3, 'note', 'TEXT')
    await column(page, 3).default.fill("'-'")
    await expect(sqlPreview(page)).toHaveValue(/ALTER TABLE t ADD COLUMN note/)
    await apply(page)
    expect(await value(page, "select group_concat(id||name||note) from t")).toBe('1apple-,2banana-')
  })

  test('テーブル名と列名を変えてもデータが残る', async ({ page }) => {
    await nameInput(page).fill('items')
    await column(page, 1).name.fill('title')
    await expect(sqlPreview(page)).toHaveValue(/RENAME TO items/)
    await expect(sqlPreview(page)).toHaveValue(/RENAME COLUMN name TO title/)
    await apply(page)
    await expect(tree(page, 'items')).toBeVisible()
    await expect(tree(page, 't')).toHaveCount(0)
    expect(await value(page, 'select group_concat(title) from items')).toBe('apple,banana')
  })

  test('列の削除は注意を出して、他の列のデータを残す', async ({ page }) => {
    await column(page, 2).remove.click()
    await expect(issues(page)).toContainText('データは失われます')
    await expect(sqlPreview(page)).toHaveValue(/DROP COLUMN qty/)
    await apply(page)
    expect(await columnsOf(page, 't')).toBe('id,name')
    expect(await value(page, 'select group_concat(name) from t')).toBe('apple,banana')
  })

  test('型の変更は作り直しになり、データが引き継がれる', async ({ page }) => {
    await column(page, 2).type.fill('INTEGER')
    await expect(mode(page)).toHaveText('テーブルを作り直して変更')
    await expect(sqlPreview(page)).toHaveValue(/new__t/)
    await apply(page)
    expect(await value(page, 'select group_concat(typeof(qty)||qty) from t')).toBe('integer10,integer20')
    expect(await value(page, "select count(*) from sqlite_master where name like 'new__%'")).toBe('0')
  })

  test('NULL がある列を NOT NULL にすると失敗し、元のまま残る', async ({ page }) => {
    await dialog(page).getByRole('button', { name: '閉じる' }).click()
    await setup(page, 'insert into t(id) values (3);')
    await contextMenu(page, 't', 'Edit DDL')
    await column(page, 1).notNull.check()
    await expect(issues(page)).toContainText('NULL が入っている行があると失敗します')
    await okButton(page).click()
    await expect(toast(page, 'error')).toContainText('NOT NULL constraint failed')
    await dialog(page).getByRole('button', { name: '閉じる' }).click()

    expect(await value(page, `select count(*)||','||(select "notnull" from pragma_table_info('t') where name='name') from t`)).toBe('3,0')
    expect(await value(page, "select count(*) from sqlite_master where name like 'new__%'")).toBe('0')
  })

  test('Query で開いただけでは確定しない', async ({ page }) => {
    await addColumn(page, 3, 'note')
    await dialog(page).getByRole('button', { name: 'Query で開く' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Query: t' })).toBeVisible()
    expect(await columnsOf(page, 't')).toBe('id,name,qty')
  })
})

test('Query で開いた SQL を実行すると変更が確定する', async ({ page }) => {
  await setup(page, BASE)
  await contextMenu(page, 't', 'Edit DDL')
  await addColumn(page, 3, 'note')
  await dialog(page).getByRole('button', { name: 'Query で開く' }).click()
  await pane(page).getByRole('button', { name: 'Execute' }).click()
  await expect(pane(page).locator('.query-error')).toHaveCount(0)
  expect(await columnsOf(page, 't')).toBe('id,name,qty,note')
})

test('作り直しで ROWID・AUTOINCREMENT・インデックス・トリガー・ビューが引き継がれる', async ({ page }) => {
  await setup(page, `
create table a(id integer primary key autoincrement, v text);
create table log(v text);
create index ix_a on a(v);
create trigger tr_a after insert on a begin insert into log values (new.v); end;
create view va as select v from a;
insert into a(v) values ('x'), ('y'), ('z');
delete from a where id = 3;`)
  await contextMenu(page, 'a', 'Edit DDL')
  await dialog(page).getByLabel('作り直し方式を使う').check()
  await expect(mode(page)).toHaveText('テーブルを作り直して変更')
  await apply(page)

  expect(await value(page, "select group_concat(name) from (select name from sqlite_master where name in ('ix_a','tr_a','va') order by name)")).toBe('ix_a,tr_a,va')
  expect(await value(page, "select count(*) from log")).toBe('3')
  await setup(page, "insert into a(v) values ('w');")
  // 削除済みの 3 は再利用されない。トリガーも動く
  expect(await value(page, "select max(id) from a")).toBe('4')
  expect(await value(page, "select count(*) from log")).toBe('4')
  expect(await value(page, "select group_concat(v) from va")).toBe('x,y,w')
})

test('仮想テーブルは DDL エディタで開けない', async ({ page }) => {
  await setup(page, 'create virtual table ft using fts3(body);')
  await contextMenu(page, 'ft', 'Edit DDL')
  await expect(toast(page, 'error')).toContainText('仮想テーブル')
  await expect(dialog(page)).toHaveCount(0)
})

// ---------------------------------------------------------------- ビュー

test.describe('ビュー', () => {
  test.beforeEach(async ({ page }) => setup(page, BASE))
  const viewSql = page => dialog(page).locator('.ddl-view-sql')

  test('作成して、定義を変更できる', async ({ page }) => {
    await tools(page, 'New View')
    await viewSql(page).fill('CREATE VIEW v AS SELECT name FROM t')
    await apply(page)
    expect(await value(page, 'select group_concat(name) from v')).toBe('apple,banana')

    await contextMenu(page, 'v', 'Edit DDL')
    await expect(okButton(page)).toBeDisabled()
    await viewSql(page).fill('CREATE VIEW v AS SELECT name FROM t WHERE id = 2')
    await apply(page)
    expect(await value(page, 'select group_concat(name) from v')).toBe('banana')
  })

  test('CREATE VIEW で始まらない SQL は適用できない', async ({ page }) => {
    await tools(page, 'New View')
    await viewSql(page).fill('DROP TABLE t')
    await expect(issues(page)).toContainText('CREATE VIEW')
    await expect(okButton(page)).toBeDisabled()
  })

  test('変更に失敗したら、元のビューが残る', async ({ page }) => {
    await setup(page, 'create view v as select name from t;')
    await contextMenu(page, 'v', 'Edit DDL')
    await viewSql(page).fill('CREATE VIEW v AS SELECT FROM')
    await okButton(page).click()
    await expect(toast(page, 'error')).toContainText('適用できませんでした')
    await dialog(page).getByRole('button', { name: '閉じる' }).click()
    expect(await value(page, 'select group_concat(name) from v')).toBe('apple,banana')
  })
})

// ---------------------------------------------------------------- 削除

test.describe('Drop', () => {
  test.beforeEach(async ({ page }) => setup(page, `${BASE}\ncreate view v as select 1 as one;`))

  test('キャンセルすると残り、Drop すると消える', async ({ page }) => {
    await contextMenu(page, 't', 'Drop…')
    await dialog(page).getByRole('button', { name: 'キャンセル' }).click()
    await expect(tree(page, 't')).toBeVisible()

    await contextMenu(page, 't', 'Drop…')
    await dialog(page).getByRole('button', { name: 'Drop', exact: true }).click()
    await expect(tree(page, 't')).toHaveCount(0)
    expect(await value(page, "select count(*) from sqlite_master where name='t'")).toBe('0')
  })

  test('ビューを削除できる', async ({ page }) => {
    await contextMenu(page, 'v', 'Drop…')
    await expect(dialog(page)).toContainText('ビューの定義が削除されます')
    await dialog(page).getByRole('button', { name: 'Drop', exact: true }).click()
    await expect(tree(page, 'v')).toHaveCount(0)
    await expect(tree(page, 't')).toBeVisible()
  })
})
