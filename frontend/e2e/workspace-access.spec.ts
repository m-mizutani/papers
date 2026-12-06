import { expect, test, type Page } from '@playwright/test'
import { ANONYMOUS_URL, blocks, createPaper, editBlock, editor, eventually, finishEditing, homeOf, msg, openPaper, synced, topBlocks, unique } from './helpers'

// The handbook workspace (examples/config/handbook.rego) lets everyone read
// and comment, only dev@localhost write the body, and nobody write HTML.
const HANDBOOK = 'handbook'

test.describe('anonymous users', () => {
  test.use({ baseURL: ANONYMOUS_URL })

  test('T23 an anonymous user reads and comments in the handbook, and writes nothing else', async ({ page }) => {
    await page.goto(`/ws/${HANDBOOK}`)
    await expect(page.getByRole('note')).toContainText(msg('commentOnlyWorkspace'))
    const sidebar = page.getByRole('complementary', { name: msg('workspace') })
    await expect(sidebar.getByRole('button', { name: msg('newPaper') })).toHaveCount(0)
    await expect(sidebar.getByRole('button', { name: msg('newInside', { title: msg('home') }) })).toHaveCount(0)
    await expect(page.getByRole('button', { name: msg('saveVersion') })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: msg('paperTitle'), exact: true })).toHaveAttribute('readonly', '')

    // the API agrees: the body is refused, comments are not
    const home = await homeOf(page.request, HANDBOOK)
    const write = await page.request.post(`/api/v1/workspaces/${HANDBOOK}/papers/${home}/ops`, { headers: { 'X-Requested-With': 'papers' }, data: { ops: [{ op: 'insert', type: 'paragraph', content: 'x' }] } })
    expect(write.status()).toBe(403)
    // The handbook here is empty (only dev@localhost writes its body), so
    // a comment has no block to go on: it gets past the permission and
    // stops at the missing block.
    const comment = await page.request.post(`/api/v1/workspaces/${HANDBOOK}/papers/${home}/ops`, { headers: { 'X-Requested-With': 'papers' }, data: { ops: [{ op: 'insert_comment', block_id: 'nosuchblock', body: 'hi' }] } })
    expect(comment.status()).toBeGreaterThanOrEqual(400)
    expect(comment.status()).not.toBe(403)
  })
})

test.describe('the editor', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('T24 HTML pasted into the handbook is refused with a toast; text is written', async ({ page, request }) => {
    // an html block copied in another workspace
    const from = await createPaper(request, { title: unique('Snippets'), markdown: '```html\n<p>hello</p>\n```' })
    await openPaper(page, from.id)
    await selectFirst(page)
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.getByText(msg('blockCopied'))).toBeVisible()

    const paper = await createPaper(request, { title: unique('Rules'), markdown: 'first' }, HANDBOOK)
    await openPaper(page, paper.id, HANDBOOK)
    await expect(page.getByRole('note')).toHaveCount(0)
    await editBlock(page, 0)
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.getByRole('status').filter({ hasText: msg('htmlDenied') })).toBeVisible()
    expect((await topBlocks(request, paper.id, HANDBOOK)).map((b) => b.type)).toEqual(['paragraph'])

    await editBlock(page, 0)
    await editor(page).pressSequentially(' and more')
    await finishEditing(page)
    await eventually(() => topBlocks(request, paper.id, HANDBOOK), (bs) => bs.map((b) => `${b.type}:${b.content}`).join(',') === 'paragraph:first and more', 'written')
    await synced(page)
    await expect(blocks(page)).toHaveCount(1)
  })
})

/** Selects the first block by dragging in the left margin. */
async function selectFirst(page: Page): Promise<void> {
  const b = await blocks(page).nth(0).locator('.bd').boundingBox()
  if (!b) throw new Error('no block')
  const x = b.x - 60
  await page.mouse.move(x, b.y + 10)
  await page.mouse.down()
  await page.mouse.move(x + 4, b.y + 18, { steps: 2 })
  await page.mouse.move(x + 10, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.locator('.blocks > .blk.sel')).toHaveCount(1)
}
