import { expect, test, type Page } from '@playwright/test'
import type { Comment } from '../src/api/types'
import { blocks, blocksOf, body, call, createPaper, editBlock, editor, eventually, finishEditing, msg, openPaper, ops, saveVersion, synced, topBlocks, unique, WS } from './helpers'

// Comments on blocks and on ranges of their text (model.md D25): written
// from the toolbar over selected text, the block menu, or a selection in an
// HTML document; listed in the comments panel beside the paper.

const commentsOf = (request: Parameters<typeof createPaper>[0], paper: string) =>
  call<{ comments: Comment[] }>(request, 'GET', `/workspaces/${WS}/papers/${paper}/comments`).then((r) => r.comments)

const panel = (page: Page) => page.locator('aside.drawer', { has: page.locator('.cdr-b') })
const composer = (page: Page) => panel(page).locator('.cth.comp .rich-editor')
const commentsButton = (page: Page) => page.locator('.top .cbtn')

/** Selects text in the block being edited, as a drag over it would. */
async function selectInEditor(page: Page, text: string): Promise<void> {
  await editor(page).evaluate((el, want) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(want)
      if (at < 0) continue
      const r = document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + want.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
      return
    }
    throw new Error(`"${want}" is not in the editor`)
  }, text)
  await expect(page.getByRole('toolbar', { name: msg('formatting') })).toBeVisible()
}

/** A paper whose first block has a comment on `range` (written through the API, as an agent would). */
async function commented(request: Parameters<typeof createPaper>[0], text: string, range: string, body = 'Who owns this?') {
  const paper = await createPaper(request, { title: unique('Comments'), markdown: text })
  const [b] = await topBlocks(request, paper.id)
  if (!b) throw new Error('no block')
  const res = await call<{ refs: Record<string, string> }>(request, 'POST', `/workspaces/${WS}/papers/${paper.id}/ops`, {
    ops: [
      { op: 'update', block_id: b.id, base_rev: b.rev, content: b.content.replace(range, `[${range}]{comment=ref:c1}`) },
      { op: 'insert_comment', ref: 'c1', block_id: b.id, body },
    ],
  })
  return { paper, block: b, comment: res.refs.c1 ?? '' }
}

test('T8 selecting text and choosing Comment writes a comment on that range', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Launch'), markdown: 'Confirm the rollback plan with the on-call team.' })
  await openPaper(page, paper.id)
  await editBlock(page, 0)
  await selectInEditor(page, 'rollback plan')
  await page.locator('.fmt').getByRole('button', { name: msg('comment') }).click()

  // the range shows dashed while the comment is written
  await expect(panel(page).locator('.cth.comp .cq')).toHaveText('rollback plan')
  await expect(body(page, 0).locator('.cmt.draft')).toHaveText('rollback plan')
  await expect(panel(page).getByRole('button', { name: msg('comment'), exact: true })).toBeDisabled()
  await composer(page).click()
  await page.keyboard.type('Who owns this?')
  await page.keyboard.press('Control+Enter')

  await expect(panel(page).locator('.cth.comp')).toHaveCount(0)
  await expect(body(page, 0).locator('.cmt')).toHaveText('rollback plan')
  await expect(blocks(page).nth(0).locator('.cbadge')).toContainText('1')
  await expect(commentsButton(page).locator('.cnum')).toHaveText('1')
  const [c] = await commentsOf(request, paper.id)
  expect(c?.quote).toBe('rollback plan')
  expect((await blocksOf(request, paper.id))[0]?.content).toBe(`Confirm the [rollback plan]{comment=${c?.id}} with the on-call team.`)

  await page.reload()
  await expect(body(page, 0).locator('.cmt')).toHaveText('rollback plan')
  await expect(blocks(page).nth(0).locator('.cbadge')).toContainText('1')
})

test('T11 Enter before a range moves its comment with the text to the new block', async ({ page, request }) => {
  const { paper, comment } = await commented(request, 'Before launch: rollback plan', 'rollback plan')
  await openPaper(page, paper.id)
  // at the start of the text, away from the range (pressing a range opens its comment)
  await blocks(page).nth(0).locator('.txt').click({ position: { x: 2, y: 4 } })
  await expect(editor(page)).toBeFocused()
  await page.keyboard.press('Home')
  for (let i = 0; i < 'Before launch: '.length; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await synced(page)

  await expect(blocks(page)).toHaveCount(2)
  await expect(blocks(page).nth(0).locator('.cbadge')).toHaveCount(0)
  await expect(blocks(page).nth(1).locator('.cbadge')).toContainText('1')
  const top = await topBlocks(request, paper.id)
  await eventually(() => commentsOf(request, paper.id), (cs) => cs.find((c) => c.id === comment)?.block_id === top[1]?.id, 'comment moved')
  await blocks(page).nth(1).locator('.cbadge').click()
  await expect(panel(page).locator('.cth.on .cq')).toHaveText('rollback plan')
})

test('T15 deleting all the commented text keeps the comment on its block and says so', async ({ page, request }) => {
  const { paper } = await commented(request, 'Ship the pricing page', 'pricing page')
  await openPaper(page, paper.id)
  await editBlock(page, 0)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Ship it')
  await finishEditing(page)

  await expect(blocks(page).nth(0).locator('.cbadge')).toContainText('1')
  await commentsButton(page).click()
  const gone = panel(page).locator('.cq.gone')
  await expect(gone.locator('.lbl')).toHaveText(msg('commentRemoved'))
  await expect(gone.locator('s')).toHaveText('pricing page')
  await eventually(() => commentsOf(request, paper.id), (cs) => cs[0]?.place === 'removed', 'place removed')
})

test('T20 deleting a block with comments asks first, and its comments stay under Deleted', async ({ page, request }) => {
  const { paper } = await commented(request, 'Ask legal about the price wording.\n\nNo comments here.', 'price wording')
  await saveVersion(request, paper.id)
  await openPaper(page, paper.id)

  // a block without comments goes at once
  await blocks(page).nth(1).locator('.hdl').click()
  await page.getByRole('menuitem', { name: msg('deleteBlock') }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(blocks(page)).toHaveCount(1)

  await blocks(page).nth(0).locator('.hdl').click()
  await page.getByRole('menuitem', { name: msg('deleteBlock') }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(msg('deleteWithComments', { n: 1 }))
  await dialog.getByRole('button', { name: msg('cancel') }).click()
  await expect(blocks(page)).toHaveCount(1)

  await blocks(page).nth(0).locator('.hdl').click()
  await page.getByRole('menuitem', { name: msg('deleteBlock') }).click()
  await page.getByRole('dialog').getByRole('button', { name: msg('commentDelete') }).click()
  await synced(page)
  await expect(blocks(page)).toHaveCount(0)

  await commentsButton(page).click()
  await panel(page).getByRole('button', { name: msg('commentsDeleted') }).click()
  const th = panel(page).locator('.cth')
  await expect(th).toHaveCount(1)
  await expect(th.locator('.cq.gone')).toContainText('Ask legal about the price wording.')
  await th.getByRole('link', { name: msg('viewInVersion', { n: 1 }) }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${paper.id}/v/1#`))
  await expect(page.locator('.blk.cfocus')).toContainText('Ask legal')
})

test('T22 typing @ in a comment inserts a mention', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Mention'), markdown: 'Check the error budget' })
  await openPaper(page, paper.id)
  await blocks(page).nth(0).locator('.hdl').click()
  await page.getByRole('menuitem', { name: msg('addComment') }).click()
  await expect(panel(page).locator('.cth.comp .cq .lbl')).toHaveText(msg('wholeBlock'))
  await composer(page).click()
  await page.keyboard.type('Ask @Dev')
  await expect(page.locator('.mentionpop [role="option"]', { hasText: 'Developer' })).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.type('please')
  await panel(page).getByRole('button', { name: msg('comment'), exact: true }).click()
  await expect(panel(page).locator('.cth .cbody .mention')).toHaveText('@Developer')
  const [c] = await commentsOf(request, paper.id)
  expect(c?.body).toMatch(/^Ask \[@Developer\]\{user=\w{22}\} please$/)
  expect(c?.place).toBe('block')
})

test('T26 a reply, then Resolve, moves the comment to Resolved; Reopen brings it back', async ({ page, request }) => {
  const { paper } = await commented(request, 'Freeze deploys from Thursday', 'Thursday')
  await openPaper(page, paper.id)
  await commentsButton(page).click()
  const th = panel(page).locator('.cth').first()
  await th.getByRole('button', { name: msg('replyPlaceholder') }).click()
  await page.keyboard.type('From Friday.')
  await page.keyboard.press('Control+Enter')
  await expect(th.locator('.cc')).toHaveCount(2)

  await th.getByRole('button', { name: msg('resolve') }).click()
  await expect(panel(page).locator('.cempty')).toHaveText(msg('noComments'))
  await expect(body(page, 0).locator('.cmt')).toHaveCount(0)
  await expect(blocks(page).nth(0).locator('.cbadge')).toHaveCount(0)
  await panel(page).getByRole('button', { name: msg('commentsResolved') }).click()
  await expect(panel(page).locator('.cth.res .cacts')).toContainText('Resolved by')
  await panel(page).getByRole('button', { name: msg('reopen') }).click()
  await expect(panel(page).locator('.cempty')).toHaveText(msg('noResolvedComments'))
  await expect(body(page, 0).locator('.cmt')).toHaveText('Thursday')
})

test('T29 a comment written in one page shows in another at once', async ({ page, request, browser }) => {
  const paper = await createPaper(request, { title: unique('Two'), markdown: 'The pricing page goes live at 10:00.' })
  const other = await browser.newPage()
  await openPaper(page, paper.id)
  await openPaper(other, paper.id)
  await editBlock(page, 0)
  await selectInEditor(page, 'live at 10:00')
  await page.locator('.fmt').getByRole('button', { name: msg('comment') }).click()
  await composer(page).click()
  await page.keyboard.type('JST or UTC?')
  await page.keyboard.press('Control+Enter')
  await expect(body(other, 0).locator('.cmt')).toHaveText('live at 10:00')
  await expect(blocks(other).nth(0).locator('.cbadge')).toContainText('1')
  await other.close()
})

test('T48 text selected in an HTML paper gets a comment, highlighted in the frame, and not found once rewritten', async ({ page, request }) => {
  const html = '<!doctype html><html><body><h1>Q4 launch report</h1><p>Sign-ups grew 18%.</p><p id="r">The rollback plan is not tested yet.</p></body></html>'
  const paper = await createPaper(request, { title: unique('Report'), kind: 'html', html })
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
  await page.locator('.cfloat').getByRole('button', { name: msg('comment') }).click()
  await expect(panel(page).locator('.cth.comp .cq')).toHaveText('rollback plan')
  await composer(page).click()
  await page.keyboard.type('Who tests it?')
  await page.keyboard.press('Control+Enter')

  await expect(panel(page).locator('.cth:not(.comp) .cq')).toHaveText('rollback plan')
  // the new comment is the selected one, highlighted in the frame with --comment-bg-on
  const highlighted = () => frame.locator('body').evaluate(() => {
    const h = (CSS as unknown as { highlights: Map<string, Set<unknown>> }).highlights
    return (h.get('papers-comment')?.size ?? 0) + (h.get('papers-comment-on')?.size ?? 0)
  })
  await expect.poll(highlighted).toBe(1)
  await expect(panel(page).locator('.cq.gone')).toHaveCount(0)
  const [c] = await commentsOf(request, paper.id)
  expect(c?.place).toBe('html')
  const shown = 'Q4 launch reportSign-ups grew 18%.The rollback plan is not tested yet.'
  const at = shown.indexOf('rollback plan')
  expect(c?.selector).toEqual({ exact: 'rollback plan', prefix: shown.slice(at - 32, at), suffix: ' is not tested yet.', position: at })

  const doc = await call<{ rev: number }>(request, 'GET', `/workspaces/${WS}/papers/${paper.id}/html`)
  await ops(request, paper.id, [{ op: 'set_html', html: '<!doctype html><html><body><h1>Q4 launch report</h1><p>All tested.</p></body></html>', base_rev: doc.rev }])
  await expect(panel(page).locator('.cq.gone .lbl')).toHaveText(msg('commentNotFound'))
})

// spec: phone support. On a wide screen the panel stays as it was left.
test('phone T5 on a wide screen the comments panel is open again after a reload', async ({ page, request }) => {
  const paper = await createPaper(request, { title: unique('Wide panel'), markdown: 'body' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await openPaper(page, paper.id)
  await commentsButton(page).click()
  await expect(panel(page)).toBeVisible()
  await page.reload()
  await expect(panel(page)).toBeVisible()
  await commentsButton(page).click()
  await expect(panel(page)).toHaveCount(0)
})
