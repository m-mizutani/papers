import { expect, test, type Page } from '@playwright/test'
import { blocks, createPaper, editBlock, editor, eventually, msg, openPaper, saveVersion, synced, topBlocks, unique, WS } from './helpers'

// Copy, cut and paste of selected blocks (spec: block clipboard).

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

const SIX = 'zero\n\none\n\ntwo\n\nthree\n\nfour\n\nfive'
const selected = (page: Page) => page.locator('.blocks > .blk.sel')
const order = (bs: { content: string }[]) => bs.map((b) => b.content).join(',')
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText())

/** Selects blocks from-to by dragging in the left margin. */
async function select(page: Page, from: number, to: number): Promise<void> {
  const box = async (n: number) => {
    const b = await blocks(page).nth(n).locator('.bd').boundingBox()
    if (!b) throw new Error(`no block ${n}`)
    return b
  }
  const a = await box(from)
  const b = await box(to)
  const x = a.x - 60
  await page.mouse.move(x, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(x + 4, a.y + a.height / 2 + 8, { steps: 2 })
  await page.mouse.move(x + 10, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(selected(page)).toHaveCount(to - from + 1)
}

test('T13 Ctrl+C on selected blocks puts their Markdown on the clipboard', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Copy'), markdown: 'zero\n\n- one\n- two\n\nthree' })
  await openPaper(page, paper.id)
  await select(page, 1, 3)
  await page.keyboard.press('ControlOrMeta+c')
  await expect(page.getByText(msg('blocksCopied', { n: 3 }))).toBeVisible()
  expect(await clipboard(page)).toBe('- one\n- two\n\nthree\n')
})

test('T14 Ctrl+X removes the selected blocks and Ctrl+V puts them after the selection', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Cut'), markdown: SIX })
  await openPaper(page, paper.id)
  await select(page, 1, 2)
  await page.keyboard.press('ControlOrMeta+x')
  await eventually(() => topBlocks(request, paper.id), (bs) => order(bs) === 'zero,three,four,five', 'cut')
  await synced(page)
  await select(page, 2, 2)
  await page.keyboard.press('ControlOrMeta+v')
  await eventually(() => topBlocks(request, paper.id), (bs) => order(bs) === 'zero,three,four,one,two,five', 'pasted')
  await expect(page.getByText(msg('blocksPasted', { n: 2 }))).toBeVisible()
})

test('T15 Ctrl+X on a selection with a child paper removes nothing and copies nothing', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Cut child'), markdown: 'a\n\nb' })
  await createPaper(request, { title: unique('Child'), parent: paper.id })
  await openPaper(page, paper.id)
  await expect(blocks(page)).toHaveCount(3)
  await page.evaluate(() => navigator.clipboard.writeText('before'))
  await select(page, 1, 2)
  await page.keyboard.press('ControlOrMeta+x')
  await expect(page.getByText(msg('childPapersInSelection'))).toBeVisible()
  await expect(blocks(page)).toHaveCount(3)
  expect(await clipboard(page)).toBe('before')
  expect((await topBlocks(request, paper.id)).length).toBe(3)
})

test('T16 T18 blocks pasted in another paper keep their types and props, stay selected, and one undo removes them', async ({ page, request }) => {
  const from = await createPaper(request, { title: unique('From'), markdown: 'intro\n\n## Head\n\n- [x] done' })
  const to = await createPaper(request, { title: unique('To'), markdown: 'x\n\ny' })
  await openPaper(page, from.id)
  await select(page, 1, 2)
  await page.keyboard.press('ControlOrMeta+c')
  await expect(page.getByText(msg('blocksCopied', { n: 2 }))).toBeVisible()
  const src = (await topBlocks(request, from.id)).slice(1)

  await openPaper(page, to.id)
  await select(page, 0, 0)
  await page.keyboard.press('ControlOrMeta+v')
  const bs = await eventually(() => topBlocks(request, to.id), (b) => order(b) === 'x,Head,done,y', 'pasted')
  expect(bs.slice(1, 3).map((b) => [b.type, b.props])).toEqual(src.map((b) => [b.type, b.props]))
  await expect(selected(page).locator('.txt')).toHaveText(['Head', 'done'])

  await synced(page)
  await page.keyboard.press('ControlOrMeta+z')
  await eventually(() => topBlocks(request, to.id), (b) => order(b) === 'x,y', 'undone')
})

test('T17 Ctrl+V while editing a block pastes after it and keeps what was typed', async ({ page, request }) => {
  const from = await createPaper(request, { title: unique('From'), markdown: 'one\n\ntwo' })
  const to = await createPaper(request, { title: unique('To'), markdown: 'x\n\ny' })
  await openPaper(page, from.id)
  await select(page, 0, 1)
  await page.keyboard.press('ControlOrMeta+c')
  await expect(page.getByText(msg('blocksCopied', { n: 2 }))).toBeVisible()

  await openPaper(page, to.id)
  await editBlock(page, 0)
  await page.keyboard.type(' more')
  await page.keyboard.press('ControlOrMeta+v')
  await eventually(() => topBlocks(request, to.id), (b) => order(b) === 'x more,one,two,y', 'pasted')
})

test('T19 text from outside papers pasted on a selection becomes blocks line by line', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Outside'), markdown: 'x\n\ny' })
  await openPaper(page, paper.id)
  await page.evaluate(() => navigator.clipboard.writeText('- a\n- b'))
  await select(page, 0, 0)
  await page.keyboard.press('ControlOrMeta+v')
  const bs = await eventually(() => topBlocks(request, paper.id), (b) => order(b) === 'x,a,b,y', 'pasted')
  expect(bs.slice(1, 3).map((b) => b.type)).toEqual(['bulleted_list_item', 'bulleted_list_item'])
})

test('T20 Ctrl+C on text selected in a block copies only that text', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Text copy'), markdown: 'hello world\n\nnext' })
  await openPaper(page, paper.id)
  await page.evaluate(() => localStorage.removeItem('papers.clipboard'))
  await editBlock(page, 0)
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => clipboard(page)).toBe('hello world')
  expect(await page.evaluate(() => localStorage.getItem('papers.clipboard'))).toBeNull()
  await expect(editor(page)).toBeFocused()
})

test('T21 a saved version shown read-only pastes nothing', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Version'), markdown: SIX })
  await saveVersion(request, paper.id)
  await page.goto(`/ws/${WS}/p/${paper.id}/v/1`)
  await expect(blocks(page)).toHaveCount(6)
  await page.evaluate(() => navigator.clipboard.writeText('pasted'))
  await blocks(page).nth(1).locator('.bd').click()
  await page.keyboard.press('ControlOrMeta+v')
  await page.keyboard.press('ControlOrMeta+x')
  await expect(blocks(page)).toHaveCount(6)
  expect(order(await topBlocks(request, paper.id))).toBe('zero,one,two,three,four,five')
})
