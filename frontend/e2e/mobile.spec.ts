import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Comment, Paper } from '../src/api/types'
import { blocks, blocksOf, call, createPaper, editor, eventually, homeOf, msg, openPaper, ops, saveVersion, synced, topBlocks, touchDrag, unique, WS } from './helpers'

// A phone (the "mobile" project: Pixel 7, touch, no hover, 412px wide).
// Everything here is done with taps and touch drags, never the mouse or the
// keyboard shortcuts a phone does not have (spec: phone support).

const FIVE = 'B1 one\n\nB2 two\n\nB3 three\n\nB4 four\n\nB5 five'
const contents = async (request: APIRequestContext, paper: string) => (await topBlocks(request, paper)).map((b) => b.content)
const handle = (page: Page, n: number) => blocks(page).nth(n).locator('.hdl')
const text = (page: Page, n: number) => blocks(page).nth(n).locator('.txt')
const bar = (page: Page) => page.getByRole('toolbar', { name: msg('selectionActions') })
const barButton = (page: Page, label: string) => bar(page).getByRole('button', { name: label, exact: true })
const panel = (page: Page) => page.locator('aside.drawer')
const selected = (page: Page) => page.locator('.blocks > .blk.sel')

/** A menu item by its label; items with a shortcut show it after the label. */
const item = (page: Page, label: string) => page.getByRole('menuitem', { name: new RegExp(`^${label}( |$)`) })

/** Opens the block menu of the n-th block with a tap on its handle and picks an item. */
async function blockMenu(page: Page, n: number, label: string): Promise<void> {
  await handle(page, n).tap()
  await item(page, label).tap()
}

/** Opens the paper's "More" menu with a tap and picks an item. */
async function pageMenu(page: Page, label: string): Promise<void> {
  // A tap right after a touch drag ends is sometimes not delivered in the
  // emulated phone, so the tap is tried again until the menu is open.
  await expect(async () => {
    if (!(await page.getByRole('menu').isVisible())) await page.getByRole('button', { name: msg('more'), exact: true }).tap()
    await expect(item(page, label)).toBeVisible({ timeout: 1000 })
  }).toPass()
  await item(page, label).tap()
}

/** Selects blocks from..to with taps: Select from the first one's menu, then a tap on the last one. */
async function selectRange(page: Page, from: number, to: number): Promise<void> {
  await blockMenu(page, from, msg('selectBlock'))
  if (to !== from) await text(page, to).tap()
  await expect(selected(page)).toHaveCount(to - from + 1)
}

/** Counts the batches the page sends from now on. */
function countBatches(page: Page): () => number {
  let n = 0
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/ops')) n++ })
  return () => n
}

/** Selects text in the block being edited, as a long press and drag would. */
async function selectInEditor(page: Page, want: string): Promise<void> {
  await editor(page).evaluate((el, w) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(w)
      if (at < 0) continue
      const r = document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + w.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
      return
    }
    throw new Error(`"${w}" is not in the editor`)
  }, want)
}

test.describe('the comments and history panel', () => {
  test('T1 another paper opens with the panel closed', async ({ page, request }) => {
    const b = await createPaper(request, { title: unique('Panel B') })
    const a = await createPaper(request, { title: unique('Panel A'), parent: b.id, markdown: 'body' })
    await openPaper(page, b.id)
    // into A within the app, so going back is the app's own navigation
    await page.locator('.child', { hasText: a.title }).tap()
    await expect(page).toHaveURL(new RegExp(`/p/${a.id}$`))
    await page.locator('.top .cbtn').tap()
    await expect(panel(page)).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/p/${b.id}$`))
    await expect(panel(page)).toHaveCount(0)
  })

  test('T2 a reload starts with the panel closed and the stored choice untouched', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Panel reload'), markdown: 'body' })
    await openPaper(page, paper.id)
    const before = await page.evaluate(() => localStorage.getItem('papers.drawer'))
    await page.locator('.top .cbtn').tap()
    await expect(panel(page)).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('papers.drawer'))).toBe(before)
    await page.reload()
    await expect(page.locator('.sync')).toHaveText(msg('synced'))
    await expect(panel(page)).toHaveCount(0)
  })

  test('T3 a tap beside the panel closes it without touching the paper', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Panel scrim'), markdown: 'body' })
    await openPaper(page, paper.id)
    await page.locator('.top .cbtn').tap()
    await expect(panel(page)).toBeVisible()
    const box = await text(page, 0).boundingBox()
    if (!box) throw new Error('no block')
    // the paper's text lies under the dark strip at the left
    await page.touchscreen.tap(12, box.y + box.height / 2)
    await expect(panel(page)).toHaveCount(0)
    await expect(editor(page)).toHaveCount(0)
  })

  test('T4 opening a version from the history keeps the panel open', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Panel version'), markdown: 'v1 body' })
    await saveVersion(request, paper.id)
    await openPaper(page, paper.id)
    await page.getByRole('button', { name: msg('history'), exact: true }).tap()
    await expect(panel(page)).toBeVisible()
    await panel(page).locator(`a.ver[href$="/v/1"]`).tap()
    await expect(page).toHaveURL(new RegExp(`/p/${paper.id}/v/1$`))
    await expect(panel(page)).toBeVisible()
  })
})

test.describe('the database table', () => {
  async function database(request: APIRequestContext, titles: string[]): Promise<string> {
    const db = await call<Paper>(request, 'POST', `/workspaces/${WS}/papers`, { title: unique('Roadmap'), parent: await homeOf(request), kind: 'database' })
    await call(request, 'POST', `/workspaces/${WS}/papers/${db.id}/ops`, { ops: [
      { op: 'add_property', name: 'Status', property_type: 'select', ref: 's' },
      { op: 'add_element', property: 'ref:s', value: 'In progress', ref: 'doing' },
      { op: 'add_property', name: 'Due', property_type: 'date' },
      ...titles.map((title) => ({ op: 'insert_item', title, set: { 'ref:s': 'ref:doing' } })),
    ] })
    return db.id
  }

  test('T8 the name column leaves the next column whole on the screen', async ({ page, request }) => {
    const db = await database(request, ['Rank search results by recent edits', 'Dark theme polish'])
    await openPaper(page, db)
    await expect(page.locator('.dbt tbody tr[data-item-id]')).toHaveCount(2)
    const name = await page.locator('.dbt th.tt').boundingBox()
    const status = await page.locator('.dbt thead th').nth(1).boundingBox()
    if (!name || !status) throw new Error('no header')
    expect(Math.round(name.width)).toBe(140)
    expect(status.x + status.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  })

  test('T9 a long name wraps onto two lines and the rest is cut', async ({ page, request }) => {
    const long = 'Telemetry values cut to the limit still exceed it once the dropped count is appended to them'
    const db = await database(request, [long])
    await openPaper(page, db)
    const vt = page.locator('.dbt td.tt .vt').first()
    await expect(vt).toContainText(long)
    const { height, line } = await vt.evaluate((el) => ({ height: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) }))
    expect(height).toBeLessThanOrEqual(line * 2 + 1)
    expect(height).toBeGreaterThan(line * 1.5)
  })
})

test.describe('selecting blocks', () => {
  test('T11 Select in the block menu selects that block and shows the bar', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Select one'), markdown: FIVE })
    await openPaper(page, paper.id)
    await blockMenu(page, 1, msg('selectBlock'))
    await expect(selected(page)).toHaveCount(1)
    await expect(blocks(page).nth(1)).toHaveClass(/\bsel\b/)
    await expect(bar(page)).toBeVisible()
    await expect(bar(page).getByRole('status')).toHaveText(msg('blockSelected'))
  })

  test('T12 a tap on another block moves the end of the range there, without editing', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Select range'), markdown: FIVE })
    await openPaper(page, paper.id)
    await blockMenu(page, 1, msg('selectBlock'))
    await text(page, 3).tap()
    await expect(selected(page)).toHaveCount(3)
    await expect(bar(page).getByRole('status')).toHaveText(msg('blocksSelected', { n: 3 }))
    await expect(editor(page)).toHaveCount(0)
    await text(page, 2).tap()
    await expect(selected(page)).toHaveCount(2)
    await expect(blocks(page).nth(1)).toHaveClass(/\bsel\b/)
    await expect(blocks(page).nth(2)).toHaveClass(/\bsel\b/)
  })

  test('T13 a tap on empty space ends the selection and adds nothing', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Select clear'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 2)
    const add = await page.getByRole('button', { name: msg('clickToAdd') }).boundingBox()
    const bottom = await bar(page).boundingBox()
    if (!add || !bottom) throw new Error('no add line')
    // the empty space below the blocks, where a tap would add a block, above the bar
    await page.touchscreen.tap(add.x + add.width / 2, Math.min(add.y + add.height - 8, bottom.y - 8))
    await expect(selected(page)).toHaveCount(0)
    await expect(bar(page)).toBeHidden()
    await expect(blocks(page)).toHaveCount(5)
    expect(await contents(request, paper.id)).toHaveLength(5)
  })
})

test.describe('the selection bar', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('T15 Move down and Move up move the selected blocks together', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar move'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 3)
    const sent = countBatches(page)
    await barButton(page, msg('moveDown')).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B5 five|B2 two|B3 three|B4 four', 'moved down')
    await synced(page)
    expect(sent()).toBe(1)
    await expect(selected(page)).toHaveCount(3)
    await barButton(page, msg('moveUp')).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B2 two|B3 three|B4 four|B5 five', 'moved back')
  })

  test('T16 Copy puts the Markdown of the selected blocks on the clipboard', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar copy'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 3)
    await barButton(page, msg('copy')).tap()
    await expect(page.locator('.toast')).toContainText(msg('blocksCopied', { n: 3 }))
    const clip = await page.evaluate(() => navigator.clipboard.readText())
    expect(clip.trim()).toBe('B2 two\n\nB3 three\n\nB4 four')
  })

  test('T17 Cut removes the blocks, and Paste puts them back after the selection', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar cut'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 2)
    await barButton(page, msg('cut')).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B4 four|B5 five', 'cut')
    await synced(page)
    await blockMenu(page, 0, msg('selectBlock'))
    await barButton(page, msg('paste')).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B2 two|B3 three|B4 four|B5 five', 'pasted')
    await expect(selected(page)).toHaveCount(2)
    await expect(blocks(page).nth(1)).toHaveClass(/\bsel\b/)
    await expect(blocks(page).nth(2)).toHaveClass(/\bsel\b/)
  })

  test('T18 Delete removes the blocks, and the notice\'s Undo brings them back', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar delete'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 2)
    await barButton(page, msg('deleteBlock')).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B4 four|B5 five', 'deleted')
    await page.locator('.toast').getByRole('button', { name: msg('undo') }).tap()
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B1 one|B2 two|B3 three|B4 four|B5 five', 'undone')
  })

  test('T19 × clears the selection and the bar goes', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar clear'), markdown: FIVE })
    await openPaper(page, paper.id)
    await selectRange(page, 1, 2)
    await bar(page).getByRole('button', { name: msg('clearSelection') }).tap()
    await expect(selected(page)).toHaveCount(0)
    await expect(bar(page)).toBeHidden()
  })

  test('T20 Cut on a range with a child paper removes nothing and copies nothing', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar child'), markdown: 'B1 one' })
    const child = await createPaper(request, { title: unique('Child'), parent: paper.id })
    await openPaper(page, paper.id)
    await expect(blocks(page)).toHaveCount(2)
    await page.evaluate(() => navigator.clipboard.writeText('before'))
    await blockMenu(page, 0, msg('selectBlock'))
    await blocks(page).nth(1).locator('.bd').tap()
    await expect(selected(page)).toHaveCount(2)
    await expect(page).toHaveURL(new RegExp(`/p/${paper.id}$`))
    await barButton(page, msg('cut')).tap()
    await expect(page.locator('.toast')).toContainText(msg('childPapersInSelection'))
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('before')
    expect((await topBlocks(request, paper.id)).map((b) => b.type)).toEqual(['paragraph', 'paper'])
    expect(child.id).toBeTruthy()
  })
})

test.describe('the selection bar without clipboard access', () => {
  test('T21 Paste that cannot read the clipboard says how to paste instead and inserts nothing', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Bar no clipboard'), markdown: FIVE })
    await openPaper(page, paper.id)
    await blockMenu(page, 0, msg('selectBlock'))
    const sent = countBatches(page)
    await barButton(page, msg('paste')).tap()
    await expect(page.locator('.toast')).toContainText(msg('pasteFailed'))
    expect(sent()).toBe(0)
    expect(await contents(request, paper.id)).toHaveLength(5)
  })
})

test.describe('indenting from the block menu', () => {
  test('T23 Indent and Outdent change a list item by one level', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Indent'), markdown: '- item' })
    await openPaper(page, paper.id)
    await blockMenu(page, 0, msg('indent'))
    await eventually(() => topBlocks(request, paper.id), (b) => b[0]?.props.indent === 1, 'indented')
    await synced(page)
    await blockMenu(page, 0, msg('outdent'))
    await eventually(() => topBlocks(request, paper.id), (b) => (b[0]?.props.indent ?? 0) === 0, 'outdented')
  })

  test('T24 Outdent is off at the left edge and Indent at the deepest level', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Indent limits'), markdown: '- item' })
    await openPaper(page, paper.id)
    await handle(page, 0).tap()
    await expect(item(page, msg('outdent'))).toBeDisabled()
    await expect(item(page, msg('indent'))).toBeEnabled()
    const [b] = await topBlocks(request, paper.id)
    if (!b) throw new Error('no block')
    await ops(request, paper.id, [{ op: 'update', block_id: b.id, props: { ...b.props, indent: 6 }, base_rev: b.rev }])
    await openPaper(page, paper.id)
    await handle(page, 0).tap()
    await expect(item(page, msg('indent'))).toBeDisabled()
    await expect(item(page, msg('outdent'))).toBeEnabled()
  })

  test('T25 paragraphs and headings have no Indent or Outdent', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('No indent'), markdown: '# Heading\n\nparagraph' })
    await openPaper(page, paper.id)
    for (const n of [0, 1]) {
      await handle(page, n).tap()
      await expect(page.getByRole('menuitem', { name: msg('insertBelow') })).toBeVisible()
      await expect(item(page, msg('indent'))).toHaveCount(0)
      await expect(item(page, msg('outdent'))).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
  })

  test('T26 Indent on the to-do being edited keeps what was typed and the edit', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Indent editing'), markdown: '- [ ] task' })
    await openPaper(page, paper.id)
    await text(page, 0).tap()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' more')
    await blockMenu(page, 0, msg('indent'))
    await expect(editor(page)).toHaveCount(1)
    await eventually(() => topBlocks(request, paper.id), (b) => b[0]?.props.indent === 1 && b[0]?.content === 'task more', 'indented with the text')
  })
})

test.describe('undo and redo from the page menu', () => {
  test('T27 Undo puts a moved block back and Redo moves it again', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Undo'), markdown: FIVE })
    await openPaper(page, paper.id)
    const from = await handle(page, 0).boundingBox()
    const last = await blocks(page).nth(4).boundingBox()
    if (!from || !last) throw new Error('no blocks')
    await touchDrag(page, { x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: from.x + from.width / 2, y: last.y + last.height - 2 })
    await eventually(() => contents(request, paper.id), (c) => c[4] === 'B1 one', 'moved')
    await synced(page)
    await pageMenu(page, msg('undo'))
    await eventually(() => contents(request, paper.id), (c) => c[0] === 'B1 one', 'undone')
    await synced(page)
    await pageMenu(page, msg('redo'))
    await eventually(() => contents(request, paper.id), (c) => c[4] === 'B1 one', 'redone')
  })

  test('T28 Undo with nothing to undo says so and sends nothing', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Nothing to undo'), markdown: 'body' })
    await openPaper(page, paper.id)
    const sent = countBatches(page)
    await pageMenu(page, msg('undo'))
    await expect(page.locator('.toast')).toContainText(msg('nothingToUndo'))
    expect(sent()).toBe(0)
  })
})

test.describe('touch use of the rest of the app', () => {
  test('T29 the sidebar opens from ☰, opens a paper and closes', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Sidebar target') })
    // opened once, so it is among the recent papers in the sidebar
    await openPaper(page, paper.id)
    await page.goto(`/ws/${WS}/papers`)
    await page.getByRole('button', { name: msg('toggleSidebar') }).first().tap()
    await expect(page.locator('.app.sb-mobile')).toHaveCount(1)
    await page.locator('.sb a', { hasText: paper.title }).first().tap()
    await expect(page).toHaveURL(new RegExp(`/p/${paper.id}$`))
    await expect(page.locator('.app.sb-mobile')).toHaveCount(0)
  })

  test('T30 a tap on a handle opens the block menu on the screen', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Handle menu'), markdown: FIVE })
    await openPaper(page, paper.id)
    await handle(page, 0).tap()
    const menu = page.locator('.pop').filter({ has: page.getByRole('menu') })
    await expect(menu).toBeVisible()
    const box = await menu.boundingBox()
    const view = page.viewportSize()
    if (!box || !view) throw new Error('no menu')
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(view.width)
    expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  })

  test('T31 dragging a handle with a finger moves the block', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Touch drag'), markdown: 'B1 one\n\nB2 two\n\nB3 three\n\nB4 four' })
    await openPaper(page, paper.id)
    const from = await handle(page, 0).boundingBox()
    const last = await blocks(page).nth(3).boundingBox()
    if (!from || !last) throw new Error('no blocks')
    await touchDrag(page, { x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: from.x + from.width / 2, y: last.y + last.height - 2 })
    await eventually(() => contents(request, paper.id), (c) => c.join('|') === 'B2 two|B3 three|B4 four|B1 one', 'moved to the end')
  })

  test('T32 text selected while editing gets a comment through the formatting toolbar', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Touch comment'), markdown: 'check the rollback plan today' })
    await openPaper(page, paper.id)
    await text(page, 0).tap()
    await expect(editor(page)).toBeFocused()
    await selectInEditor(page, 'rollback plan')
    await page.getByRole('toolbar', { name: msg('formatting') }).getByRole('button', { name: msg('comment') }).tap()
    await expect(panel(page).locator('.cth.comp .cq')).toHaveText('rollback plan')
    await panel(page).locator('.cth.comp .rich-editor').tap()
    await page.keyboard.type('Who tests it?')
    await panel(page).locator('.cth.comp').getByRole('button', { name: msg('comment'), exact: true }).tap()
    await eventually(() => call<{ comments: Comment[] }>(request, 'GET', `/workspaces/${WS}/papers/${paper.id}/comments`), (r) => r.comments.length === 1, 'comment saved')
  })

  test('T33 @ while editing offers people, and a tap inserts the mention', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Touch mention'), markdown: 'Ask' })
    await openPaper(page, paper.id)
    await text(page, 0).tap()
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' @Dev')
    const option = page.locator('.mentionpop [role="option"]', { hasText: 'Developer' })
    await expect(option).toBeVisible()
    await option.tap()
    await expect(editor(page).locator('.mention')).toHaveText('@Developer')
    await eventually(() => blocksOf(request, paper.id), (b) => (b[0]?.content ?? '').includes('[@Developer]'), 'mention saved')
  })

  test('T34 a tap on a number cell opens its editor at the bottom, and the value is saved', async ({ page, request }) => {
    const db = await call<Paper>(request, 'POST', `/workspaces/${WS}/papers`, { title: unique('Estimates'), parent: await homeOf(request), kind: 'database' })
    const res = await call<{ refs: Record<string, string> }>(request, 'POST', `/workspaces/${WS}/papers/${db.id}/ops`, { ops: [
      { op: 'add_property', name: 'Estimate', property_type: 'number', ref: 'n' },
      { op: 'insert_item', title: 'Alpha', ref: 'i1' },
    ] })
    await openPaper(page, db.id)
    await page.locator('.dbt [aria-label="Alpha · Estimate"]').tap()
    const input = page.getByRole('textbox', { name: 'Estimate' })
    await expect(input).toBeVisible()
    await input.fill('7')
    await input.press('Enter')
    await eventually(
      () => call<{ items: { item: { id: string }; values: { value: unknown }[] }[] }>(request, 'GET', `/workspaces/${WS}/papers/${db.id}/items?limit=10`),
      (r) => r.items.find((x) => x.item.id === res.refs.i1)?.values.some((v) => v.value === 7) ?? false,
      'value saved',
    )
  })

  test('T35 text selected in an HTML paper gets a comment', async ({ page, request }) => {
    const html = '<!doctype html><html><body><p id="r">The rollback plan is not tested yet.</p></body></html>'
    const paper = await createPaper(request, { title: unique('Touch HTML'), kind: 'html', html })
    await openPaper(page, paper.id)
    const frame = page.frameLocator('.htmlpage iframe')
    await expect(frame.locator('#r')).toBeVisible()
    await frame.locator('#r').evaluate((el) => {
      const t = el.firstChild as Text
      const r = document.createRange()
      r.setStart(t, 4)
      r.setEnd(t, 17)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
    })
    await page.locator('.cfloat').getByRole('button', { name: msg('comment') }).tap()
    await expect(panel(page).locator('.cth.comp .cq')).toHaveText('rollback plan')
  })

  test('T36 an icon is picked with taps', async ({ page, request }) => {
    const paper = await createPaper(request, { title: unique('Touch icon') })
    await openPaper(page, paper.id)
    await page.getByRole('button', { name: msg('addIcon') }).tap()
    await page.locator('.iconpick').getByRole('button', { name: '🚀', exact: true }).tap()
    await expect(page.getByRole('button', { name: msg('changeIcon') })).toHaveText('🚀')
  })
})
