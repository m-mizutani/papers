import { expect, test, type Page } from '@playwright/test'
import { blocks, blocksOf, createPaper, editor, eventually, msg, openPaper, ops, synced, unique } from './helpers'

// Backgrounds of whole blocks and table cells (spec: block and cell backgrounds).

/** Opens the n-th block's menu from its handle and chooses an item. */
async function blockMenu(page: Page, n: number, label: string): Promise<void> {
  const b = blocks(page).nth(n)
  await b.hover()
  await b.locator('.hdl').click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
}

const swatch = (page: Page, title: string, colour: string) => page.getByRole('button', { name: `${title} ${colour}`, exact: true })

test('T13 a block\'s menu gives it a background, which stays after a reload, and None takes it off', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Background'), markdown: 'Check these items.\n\nSecond line.' })
  await openPaper(page, paper.id)
  await blockMenu(page, 0, msg('bgColor'))
  await swatch(page, msg('bgColor'), 'yellow').click()
  await expect(blocks(page).nth(0)).toHaveClass(/has-bg bg-yellow/)
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => bs.some((b) => b.content === 'Check these items.' && b.props.background === 'yellow'), 'background saved')

  await page.reload()
  await expect(blocks(page).nth(0)).toHaveClass(/bg-yellow/)
  await expect(blocks(page).nth(1)).not.toHaveClass(/has-bg/)

  // the current colour is marked
  await blockMenu(page, 0, msg('bgColor'))
  await expect(swatch(page, msg('bgColor'), 'yellow')).toHaveAttribute('aria-pressed', 'true')
  await swatch(page, msg('bgColor'), msg('noColor')).click()
  await expect(blocks(page).nth(0)).not.toHaveClass(/has-bg/)
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => bs.every((b) => !b.props.background), 'background removed')
})

test('T7 turning a coloured block into a heading keeps its background, also while it is edited', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Background') })
  await ops(request, paper.id, [{ op: 'insert', type: 'paragraph', content: 'Coloured', props: { background: 'blue' } }])
  await openPaper(page, paper.id)
  await blockMenu(page, 0, msg('typeHeading1'))
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => bs[0]?.type === 'heading' && bs[0].props.background === 'blue', 'heading keeps blue')

  // while editing: the colour goes through the edit and the edit goes on
  await blocks(page).nth(0).locator('.txt').click()
  await expect(editor(page)).toBeFocused()
  await blockMenu(page, 0, msg('bgColor'))
  await swatch(page, msg('bgColor'), 'green').click()
  await expect(blocks(page).nth(0)).toHaveClass(/bg-green/)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type(' more')
  await page.keyboard.press('Escape')
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => bs[0]?.content === 'Coloured more' && bs[0].props.background === 'green', 'edit and colour saved')
})

test('T14 a cell\'s menu colours the cell, its row and its column', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Background table') })
  await ops(request, paper.id, [{ op: 'insert', type: 'table', props: { header_row: true }, cells: [['Item', 'Owner', 'Status'], ['Tests', 'Alice', 'Done'], ['Changelog', 'Bob', 'Blocked']] }])
  await openPaper(page, paper.id)
  const rows = page.locator('.blk.t-table table.tb tr')
  const cellOf = (r: number, c: number) => rows.nth(r).locator('td').nth(c)

  // the row of "Bob", from the cell being edited
  await cellOf(2, 1).locator('.cell').click()
  await expect(editor(page)).toBeFocused()
  await page.getByRole('button', { name: msg('cellMenu') }).click()
  await page.getByRole('menuitem', { name: msg('rowBackground'), exact: true }).click()
  await swatch(page, msg('rowBackground'), 'red').click()
  for (let c = 0; c < 3; c++) await expect(cellOf(2, c)).toHaveClass(/bg-red/)
  await expect(cellOf(1, 0)).not.toHaveClass(/has-bg/)
  // the edit goes on in the same cell
  await expect(cellOf(2, 1)).toHaveClass(/focus/)
  await expect(editor(page)).toBeFocused()
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => bs.filter((b) => b.props.background === 'red').map((b) => b.content).sort().join() === 'Blocked,Bob,Changelog', 'row coloured')

  // one cell, then the header column
  await cellOf(1, 2).locator('.cell').click()
  await page.getByRole('button', { name: msg('cellMenu') }).click()
  await page.getByRole('menuitem', { name: msg('cellBackground'), exact: true }).click()
  await swatch(page, msg('cellBackground'), 'green').click()
  await expect(cellOf(1, 2)).toHaveClass(/bg-green/)
  await page.keyboard.press('Escape')
  await cellOf(0, 0).locator('.cell').click()
  await page.getByRole('button', { name: msg('cellMenu') }).click()
  await page.getByRole('menuitem', { name: msg('colBackground'), exact: true }).click()
  // the column's cells differ, so no colour is marked
  await expect(page.locator('.sw[aria-pressed="true"]')).toHaveCount(0)
  await swatch(page, msg('colBackground'), 'blue').click()
  for (let r = 0; r < 3; r++) await expect(cellOf(r, 0)).toHaveClass(/bg-blue/)
  await synced(page)
  await eventually(() => blocksOf(request, paper.id), (bs) => {
    const of = (s: string) => bs.find((b) => b.content === s)?.props.background
    return of('Item') === 'blue' && of('Tests') === 'blue' && of('Changelog') === 'blue' && of('Done') === 'green' && of('Bob') === 'red'
  }, 'cell and column coloured')

  // a column grip's menu colours only its own column
  await page.keyboard.press('Escape')
  await page.locator('.blk.t-table').hover()
  await cellOf(0, 2).hover()
  await page.getByRole('button', { name: msg('dragColumn') }).nth(2).click()
  await expect(page.getByRole('menuitem', { name: msg('cellBackground'), exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: msg('rowBackground'), exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: msg('colBackground'), exact: true }).click()
  await swatch(page, msg('colBackground'), 'purple').click()
  for (let r = 0; r < 3; r++) await expect(cellOf(r, 2)).toHaveClass(/bg-purple/)
  await expect(cellOf(0, 1)).not.toHaveClass(/bg-purple/)
})
